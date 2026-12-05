// backend/utils/transactionService.js
// backend/utils/transactionService.js
const Transaction = require("../models/Transaction");
const { getVwap } = require("./priceIndex");
const { DEFAULT_WINDOW_DAYS } = require("./vwap");
const { validatePrice } = require("./priceValidation");
const { notify, notifyAdmins } = require("./notify");
const { validatePrice } = require("./priceValidation");
const { notify, notifyAdmins } = require("./notify");

const dailyLimit = () => Number(process.env.MAX_DAILY_SUBMISSIONS) || 10;

// Proof of transaction is on unless REQUIRE_TRANSACTION_PROOF=false.
const proofRequired = () => process.env.REQUIRE_TRANSACTION_PROOF !== "false";
const proofDeadlineDays = () => Number(process.env.PROOF_DEADLINE_DAYS) || 7;

// "Same day" is judged in Philippine time, so the cap resets at midnight
// in Manila even if the server runs in UTC.
const dayKey = (date) => date.toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
const isNewDay = (lastDate) => !lastDate || dayKey(lastDate) !== dayKey(new Date());

/** Layer 2. True if the user may still submit today. Resets the counter on a new day (caller saves). */
function checkDailyQuota(user) {
  if (isNewDay(user.lastSubmissionAt)) user.submissionCount = 0;
  return user.submissionCount < dailyLimit();
}

function consumeQuota(user) {
  if (isNewDay(user.lastSubmissionAt)) user.submissionCount = 0;
  user.submissionCount += 1;
  user.lastSubmissionAt = new Date();
}

const REASON_TEXT = {
  insufficient_data: "there are too few approved sales for this variety to judge the price",
  outside_band: "the price is outside the normal range for this variety",
  repeated_pair: "the same two accounts have traded this variety repeatedly in a short time",
};

const describeReasons = (reasons) => reasons.map((r) => REASON_TEXT[r] || r).join("; ");

/**
 * Layer 3 + save. The price is checked with the adaptive validator
 * (weighted median + MAD, cold-start rule, repeated-pair rule).
 * Flagged deals are saved as "pending" and stay out of the index.
 * Deals also stay "pending" until proof of the sale is uploaded and approved (proofStatus).
 * The VWAP is still computed and returned as the published reference.
 */
async function createTransaction({
  flowerVariety,
  price,
  volume,
  location,
  submittedBy,
  source = "manual",
  deal = null,
  farmer = null,
  buyer = null,
}) {
  const [vwapRow, check] = await Promise.all([
    getVwap(flowerVariety, DEFAULT_WINDOW_DAYS),
    validatePrice({ flowerVariety, price, farmer, buyer }),
  ]);
  const currentVWAP = vwapRow ? vwapRow.vwap : null;

  const flaggedForReview = check.flagged;
  const needsProof = source === "deal" && proofRequired();
  const status = flaggedForReview || needsProof ? "pending" : "approved";

  const transaction = await Transaction.create({
    submittedBy,
    flowerVariety,
    price,
    volume,
    location,
    source,
    deal,
    farmer,
    buyer,
    deviationPercent: check.deviationPercent, // distance from the robust median
    deviationPercent: check.deviationPercent, // distance from the robust median
    flaggedForReview,
    flagReason: check.reasons.join(",") || null,
    status,
    proofStatus: needsProof ? "awaiting" : "not_required",
    proofDueAt: needsProof ? new Date(Date.now() + proofDeadlineDays() * 86400000) : null,
  });

  // With proof required the parties already get a "upload proof" notice and admins are told
  // when proof arrives, so these "held" messages are only sent when proof isn't required.
  if (flaggedForReview && !needsProof) {
    const why = describeReasons(check.reasons);
    const detail =
      check.deviationPercent !== null
        ? `${check.deviationPercent}% from the median (allowed ${check.band}%)`
        : "no price reference yet";

    notifyAdmins({
      type: "transaction_flagged",
      title: "Transaction needs review",
      body: `${flowerVariety} at ₱${price}: ${why}. ${detail}.`,
      body: `${flowerVariety} at ₱${price}: ${why}. ${detail}.`,
      transaction: transaction._id,
    });

    const parties = [...new Set([farmer, buyer, submittedBy].filter(Boolean).map(String))];
    notify(parties, {
      type: "transaction_held",
      title: "Price under review",
      body: `Your ${flowerVariety} sale was held for admin review before it counts toward the price index.`,
      body: `Your ${flowerVariety} sale was held for admin review before it counts toward the price index.`,
      transaction: transaction._id,
    });
  }

  return {
    transaction,
    priceCheck: {
      currentVWAP,
      deviationPercent: check.deviationPercent,
      threshold: check.band, // now the adaptive band, not a fixed number
      flagged: flaggedForReview,
      proofRequired: needsProof,
      reasons: check.reasons,
      median: check.median,
      sampleSize: check.sampleSize,
      season: check.season,
    },
  };
}

module.exports = { checkDailyQuota, consumeQuota, dailyLimit, createTransaction, proofRequired };
