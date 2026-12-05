const mongoose = require("mongoose");

// One uploaded piece of evidence that the sale really happened.
const proofSchema = new mongoose.Schema(
  {
    file: { type: mongoose.Schema.Types.ObjectId, ref: "File", required: true },
    // payment      = GCash / Maya / bank transfer screenshot
    // receipt      = official receipt or sales invoice
    // delivery     = delivery receipt / slip signed on hand-over
    // other        = anything else the admin should see
    type: {
      type: String,
      enum: ["payment", "receipt", "delivery", "other"],
      required: true,
    },
    referenceNumber: { type: String, trim: true, maxlength: 60, default: null }, // e.g. GCash ref no.
    note: { type: String, trim: true, maxlength: 300, default: "" },
    imageHash: { type: String, required: true }, // SHA-256 of the uploaded bytes (detects reuse)
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const transactionSchema = new mongoose.Schema(
  {
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }, // null after anonymization
    flowerVariety: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 }, // per dozen (₱)
    volume: { type: Number, required: true, min: 0 }, // dozens
    location: { type: String, trim: true },

    // "deal"   = confirmed by both parties in chat
    // "manual" = one party reported a sale made outside the app
    source: { type: String, enum: ["manual", "deal"], default: "manual" },
    deal: { type: mongoose.Schema.Types.ObjectId, ref: "Deal", default: null },
    farmer: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    buyer: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },

    // Layer 3: boundary validation
    flaggedForReview: { type: Boolean, default: false },
    deviationPercent: { type: Number, default: null },
    flagReason: { type: String, default: null }, // e.g. "outside_band,repeated_pair"

    // Layer 4: admin moderation
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "approved" },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reviewNote: { type: String, trim: true, maxlength: 300, default: null },

    // Proof of transaction. A deal only counts toward the price index once a party has
    // uploaded proof (payment screenshot, receipt, delivery slip) and an admin approved it.
    //  not_required : older records, or REQUIRE_TRANSACTION_PROOF=false
    //  awaiting     : nothing uploaded yet
    //  submitted    : uploaded, waiting for an admin
    //  rejected     : admin asked for new proof (see proofNote); parties can upload again
    //  verified     : admin approved the proof
    proofStatus: {
      type: String,
      enum: ["not_required", "awaiting", "submitted", "rejected", "verified"],
      default: "not_required",
    },
    proofs: { type: [proofSchema], default: [] },
    proofDueAt: { type: Date, default: null },
    proofNote: { type: String, trim: true, maxlength: 300, default: null }, // why proof was rejected
  },
  { timestamps: true }
);

transactionSchema.index({ flowerVariety: 1, createdAt: -1 });
transactionSchema.index({ farmer: 1 });
transactionSchema.index({ buyer: 1 });
transactionSchema.index({ status: 1, proofStatus: 1 });
// Used to catch the same screenshot or reference number being reused on another sale.
transactionSchema.index({ "proofs.imageHash": 1 });
transactionSchema.index({ "proofs.referenceNumber": 1 });

// One deal can produce at most one transaction, enforced by the database.
transactionSchema.index(
  { deal: 1 },
  { unique: true, partialFilterExpression: { deal: { $type: "objectId" } } }
);

module.exports = mongoose.model("Transaction", transactionSchema);
