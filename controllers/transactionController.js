const crypto = require("crypto");
const mongoose = require("mongoose");
const Transaction = require("../models/Transaction");
const File = require("../models/File");
const escapeRegex = require("../utils/escapeRegex");
const { notify, notifyAdmins } = require("../utils/notify");
const { processImage } = require("../utils/imageService");

const PROOF_TYPES = ["payment", "receipt", "delivery", "other"];
const MAX_PROOFS = 5;
const PROOF_LABEL = {
  payment: "payment screenshot",
  receipt: "official receipt",
  delivery: "delivery slip",
  other: "proof",
};

const partiesOf = (t) => [
  ...new Set([t.submittedBy, t.farmer, t.buyer].filter(Boolean).map(String)),
];

// "gcash 1234 5678" and "GCASH-12345678" are the same reference.
const normalizeRef = (v) =>
  typeof v === "string" && v.trim()
    ? v
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 60)
    : null;

/**
 * @route   GET /api/transactions
 * @desc    All transactions (admin only)
 */
const getTransactions = async (req, res) => {
  try {
    const { flowerVariety, proofStatus } = req.query;
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    const filter = {};
    if (flowerVariety) filter.flowerVariety = { $regex: escapeRegex(flowerVariety), $options: "i" };
    if (proofStatus) filter.proofStatus = String(proofStatus);

    const [transactions, total] = await Promise.all([
      Transaction.find(filter)
        .populate("submittedBy", "name role")
        .populate("farmer buyer", "name")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Transaction.countDocuments(filter),
    ]);

    res.json({ transactions, pagination: { total, page, pages: Math.ceil(total / limit) } });
  } catch (err) {
    console.error("[FairBloom] Get transactions error:", err.message);
    res.status(500).json({ message: "Server error fetching transactions" });
  }
};

/**
 * @route   GET /api/transactions/mine
 * @desc    Your own history: deals you were part of, plus any older records.
 */
const getMyTransactions = async (req, res) => {
  try {
    const { flowerVariety, status } = req.query;
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    const mine = [{ submittedBy: req.user._id }, { farmer: req.user._id }, { buyer: req.user._id }];

    const filter = { $or: mine };
    if (flowerVariety) filter.flowerVariety = { $regex: escapeRegex(flowerVariety), $options: "i" };
    if (status) filter.status = String(status);

    const [transactions, total, summaryRaw] = await Promise.all([
      Transaction.find(filter)
        .populate("farmer buyer", "name")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Transaction.countDocuments(filter),
      Transaction.aggregate([
        { $match: { $or: mine } },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
            totalVolume: { $sum: "$volume" },
            totalValue: { $sum: { $multiply: ["$price", "$volume"] } },
          },
        },
      ]),
    ]);

    const summary = {};
    summaryRaw.forEach((s) => {
      summary[s._id] = {
        count: s.count,
        totalVolume: s.totalVolume,
        totalValue: Math.round(s.totalValue * 100) / 100,
      };
    });

    res.json({
      transactions,
      summary,
      pagination: { total, page, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    console.error("[FairBloom] Get my transactions error:", err.message);
    res.status(500).json({ message: "Server error fetching your transaction history" });
  }
};

/**
 * @route   GET /api/transactions/pending
 * @desc    Query: proofStatus (awaiting|submitted|rejected) to narrow the queue.
 *          proofStatus=submitted is the list of proofs waiting to be checked.
 *          `proofOverdue` is true when no proof arrived before proofDueAt.
 * @access  Private (admin only)
 */
const getPendingTransactions = async (req, res) => {
  try {
    const filter = { status: "pending" };
    if (["awaiting", "submitted", "rejected", "not_required"].includes(req.query.proofStatus)) {
      filter.proofStatus = req.query.proofStatus;
    }

    const rows = await Transaction.find(filter)
      .populate("submittedBy", "name role email")
      .populate("farmer buyer", "name")
      .populate("proofs.uploadedBy", "name role")
      .sort({ createdAt: -1 })
      .lean();

    const now = Date.now();
    const transactions = rows.map((t) => ({
      ...t,
      proofOverdue:
        ["awaiting", "rejected"].includes(t.proofStatus) &&
        !!t.proofDueAt &&
        new Date(t.proofDueAt).getTime() < now,
    }));

    res.json({ transactions, count: transactions.length });
  } catch (err) {
    console.error("[FairBloom] Get pending transactions error:", err.message);
    res.status(500).json({ message: "Server error fetching pending transactions" });
  }
};

/**
 * @route   POST /api/transactions/:id/proof   (multipart/form-data)
 * @desc    Upload proof that the sale really happened. Fields:
 *            image            (required) photo or screenshot
 *            type             (required) payment | receipt | delivery | other
 *            referenceNumber  (optional) e.g. the GCash / bank reference number
 *            note             (optional, max 300)
 *          The same image or reference number can't be used for two different sales.
 * @access  Private (the farmer or buyer of this transaction)
 */
const uploadProof = async (req, res) => {
  const type = req.body.type;
  if (!PROOF_TYPES.includes(type)) {
    return res.status(400).json({ message: `type must be one of: ${PROOF_TYPES.join(", ")}` });
  }
  if (!req.file) {
    return res.status(400).json({ message: "Attach a photo of the proof in the 'image' field" });
  }
  const note = typeof req.body.note === "string" ? req.body.note.trim() : "";
  if (note.length > 300) return res.status(400).json({ message: "Note is too long (max 300)" });
  const referenceNumber = normalizeRef(req.body.referenceNumber);

  let fileId = null;
  try {
    const transaction = await Transaction.findById(req.params.id);
    if (!transaction) return res.status(404).json({ message: "Transaction not found" });

    if (!partiesOf(transaction).includes(String(req.user._id))) {
      return res.status(403).json({ message: "You're not part of this transaction" });
    }
    if (transaction.status !== "pending") {
      return res
        .status(409)
        .json({ message: `This transaction is already '${transaction.status}'` });
    }
    if (!["awaiting", "submitted", "rejected"].includes(transaction.proofStatus)) {
      return res.status(409).json({ message: "This transaction doesn't take proof uploads" });
    }
    if (transaction.proofs.length >= MAX_PROOFS) {
      return res
        .status(409)
        .json({ message: `A transaction can have at most ${MAX_PROOFS} proofs` });
    }

    // Anti-manipulation: the same screenshot or reference number can't prove two sales.
    const imageHash = crypto.createHash("sha256").update(req.file.buffer).digest("hex");
    const reused = await Transaction.findOne({
      $or: [
        { "proofs.imageHash": imageHash },
        ...(referenceNumber ? [{ "proofs.referenceNumber": referenceNumber }] : []),
      ],
    }).select("_id proofs.imageHash proofs.referenceNumber");
    if (reused) {
      const sameImage = reused.proofs.some((p) => p.imageHash === imageHash);
      const here = String(reused._id) === String(transaction._id);
      return res.status(409).json({
        code: sameImage ? "PROOF_IMAGE_REUSED" : "PROOF_REFERENCE_REUSED",
        message: here
          ? "You already uploaded this proof for this sale."
          : sameImage
            ? "This image was already used as proof for a different sale."
            : "This reference number was already used as proof for a different sale.",
      });
    }

    let processed;
    try {
      processed = await processImage(req.file.buffer, { maxSize: 2000, quality: 85 });
    } catch (imgErr) {
      return res.status(400).json({ message: imgErr.message });
    }

    fileId = new mongoose.Types.ObjectId();
    await File.create({ _id: fileId, owner: req.user._id, kind: "proof", ...processed });

    transaction.proofs.push({
      file: fileId,
      type,
      referenceNumber,
      note,
      imageHash,
      uploadedBy: req.user._id,
    });
    transaction.proofStatus = "submitted";
    transaction.proofNote = null;
    await transaction.save();

    const flagged = transaction.flaggedForReview
      ? ` Price check also flagged it (${transaction.flagReason || "outside normal range"}).`
      : "";
    notifyAdmins({
      type: "proof_submitted",
      title: "Proof of transaction to check",
      body: `${req.user.name} uploaded a ${PROOF_LABEL[type]} for ${transaction.volume} dz ${transaction.flowerVariety} @ ₱${transaction.price}.${flagged}`,
      transaction: transaction._id,
    });
    const others = partiesOf(transaction).filter((id) => id !== String(req.user._id));
    if (others.length) {
      notify(others, {
        type: "proof_submitted",
        title: "Proof uploaded",
        body: `${req.user.name} uploaded proof for your ${transaction.flowerVariety} sale. An admin will check it.`,
        transaction: transaction._id,
      });
    }

    res.status(201).json({ transaction });
  } catch (err) {
    if (fileId) await File.deleteOne({ _id: fileId }).catch(() => {});
    if (err.name === "CastError")
      return res.status(400).json({ message: "Invalid transaction id" });
    console.error("[FairBloom] Upload proof error:", err.message);
    res.status(500).json({ message: "Server error uploading proof" });
  }
};

/**
 * @route   PATCH /api/transactions/:id/review
 * @desc    Body: { "decision": "approve" | "reject" | "request_new_proof", "reason"? }
 *            approve           : the proof (and price) check out. The sale now counts in the index.
 *                                Needs proof first, when proof is required.
 *            request_new_proof : the proof isn't good enough. Parties can upload again. Needs a reason.
 *            reject            : the sale is not accepted at all.
 * @access  Private (admin only)
 */
const reviewTransaction = async (req, res) => {
  const { decision } = req.body;
  const reason = typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, 300) : "";

  if (!["approve", "reject", "request_new_proof"].includes(decision)) {
    return res
      .status(400)
      .json({ message: "decision must be 'approve', 'reject' or 'request_new_proof'" });
  }
  if (decision === "request_new_proof" && !reason) {
    return res
      .status(400)
      .json({ message: "Give a reason so the parties know what proof to upload" });
  }

  try {
    const transaction = await Transaction.findById(req.params.id);
    if (!transaction) return res.status(404).json({ message: "Transaction not found" });

    if (transaction.status !== "pending") {
      return res.status(400).json({
        message: `This transaction is already '${transaction.status}', nothing to review`,
      });
    }

    const parties = partiesOf(transaction);

    if (decision === "request_new_proof") {
      if (transaction.proofStatus !== "submitted") {
        return res.status(400).json({ message: "There is no submitted proof to send back" });
      }
      transaction.proofStatus = "rejected";
      transaction.proofNote = reason;
      transaction.reviewedBy = req.user._id;
      const days = Number(process.env.PROOF_DEADLINE_DAYS) || 7;
      transaction.proofDueAt = new Date(Date.now() + days * 86400000);
      await transaction.save();

      notify(parties, {
        type: "proof_rejected",
        title: "Please upload new proof",
        body: `The proof for your ${transaction.flowerVariety} sale wasn't accepted: ${reason}`,
        transaction: transaction._id,
      });
      return res.json({ transaction });
    }

    if (decision === "approve" && ["awaiting", "rejected"].includes(transaction.proofStatus)) {
      return res.status(400).json({
        code: "PROOF_MISSING",
        message: "This sale has no proof to check yet. Wait for the parties to upload it.",
      });
    }

    transaction.status = decision === "approve" ? "approved" : "rejected";
    if (decision === "approve" && transaction.proofStatus === "submitted") {
      transaction.proofStatus = "verified";
    }
    transaction.reviewedBy = req.user._id;
    transaction.reviewNote = reason || null;
    await transaction.save();

    const ok = transaction.status === "approved";
    notify(parties, {
      type: `transaction_${transaction.status}`,
      title: ok ? "Transaction approved" : "Transaction rejected",
      body: ok
        ? `Your ${transaction.flowerVariety} sale was approved and now counts toward the price index.`
        : `Your ${transaction.flowerVariety} sale was rejected by an administrator.${reason ? ` Reason: ${reason}` : ""}`,
      transaction: transaction._id,
    });

    res.json({ transaction });
  } catch (err) {
    if (err.name === "CastError")
      return res.status(400).json({ message: "Invalid transaction id" });
    console.error("[FairBloom] Review transaction error:", err.message);
    res.status(500).json({ message: "Server error reviewing transaction" });
  }
};

module.exports = {
  getTransactions,
  getMyTransactions,
  getPendingTransactions,
  uploadProof,
  reviewTransaction,
};
