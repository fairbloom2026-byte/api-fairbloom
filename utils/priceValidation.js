// backend/utils/priceValidation.js
//
// Adaptive price check (replaces the fixed 30% rule).
// The VWAP stays the PUBLISHED index. This module only decides whether a
// newly confirmed deal is plausible enough to enter that index automatically.
//
// Method: recency-weighted median + MAD (robust z-score, Iglewicz & Hoaglin, 1993;
// Leys et al., 2013), with a floor/cap on the band, cold-start handling,
// a peak-season allowance, and a repeated-pair rule against ratcheting.

const Transaction = require("../models/Transaction");
const escapeRegex = require("./escapeRegex");
const { DEFAULT_WINDOW_DAYS } = require("./vwap");

const num = (value, fallback) => {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

// Initial parameters. Tune them after pilot data; all can be set in .env.
const config = () => ({
  windowDays: DEFAULT_WINDOW_DAYS,
  minSamples: num(process.env.PRICE_MIN_SAMPLES, 5), // below this, no statistics
  k: num(process.env.PRICE_MAD_K, 3.5), // robust z-score cutoff
  minBand: num(process.env.PRICE_MIN_BAND, 0.1), // never tighter than 10%
  maxBand: num(process.env.PRICE_MAX_BAND, 0.5), // never looser than 50% (before season boost)
  halfLifeDays: num(process.env.PRICE_HALF_LIFE_DAYS, 7), // recency weighting
  seasonMultiplier: num(process.env.PRICE_SEASON_MULTIPLIER, 1.5),
  pairLimit: num(process.env.PRICE_PAIR_LIMIT, 3), // deals between same two accounts...
  pairWindowDays: num(process.env.PRICE_PAIR_WINDOW_DAYS, 7), // ...for one variety in this window
  coldStart: process.env.PRICE_COLD_START === "accept" ? "accept" : "review",
});

// Peak trading periods from the interviews (FT3): Undas, Valentine's, Christmas.
// Dates are [month, day], judged in Philippine time.
const PEAKS = [
  { label: "Undas", from: [10, 24], to: [11, 2] },
  { label: "Valentine's Day", from: [2, 7], to: [2, 14] },
  { label: "Christmas", from: [12, 15], to: [12, 25] },
];

function peakSeason(date) {
  const local = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Manila" }));
  const md = (local.getMonth() + 1) * 100 + local.getDate();
  return PEAKS.find(({ from, to }) => md >= from[0] * 100 + from[1] && md <= to[0] * 100 + to[1]) || null;
}

/** Lower weighted median of [{ value, weight }]. */
function weightedMedian(items) {
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, i) => sum + i.weight, 0);
  let running = 0;
  for (const item of sorted) {
    running += item.weight;
    if (running >= total / 2) return item.value;
  }
  return sorted[sorted.length - 1].value;
}

const varietyRegex = (variety) => new RegExp(`^${escapeRegex(String(variety).trim())}$`, "i");

/**
 * @returns {Promise<{
 *   flagged: boolean, reasons: string[], sampleSize: number,
 *   median: number|null, mad: number|null, band: number|null,
 *   deviationPercent: number|null, season: string|null
 * }>}
 */
async function validatePrice({ flowerVariety, price, farmer = null, buyer = null, now = new Date() }) {
  const cfg = config();
  const reasons = [];
  const windowStart = new Date(now.getTime() - cfg.windowDays * 86400000);
  const variety = varietyRegex(flowerVariety);

  // 1. Recent APPROVED prices for this variety (the same set the VWAP uses).
  const rows = await Transaction.find({
    status: "approved",
    flowerVariety: variety,
    createdAt: { $gte: windowStart },
  })
    .select("price createdAt")
    .lean();

  // 2. Repeated-pair rule: the same farmer and buyer trading the same variety again and again.
  if (farmer && buyer) {
    const pairSince = new Date(now.getTime() - cfg.pairWindowDays * 86400000);
    const repeats = await Transaction.countDocuments({
      farmer,
      buyer,
      flowerVariety: variety,
      createdAt: { $gte: pairSince },
    });
    if (repeats >= cfg.pairLimit) reasons.push("repeated_pair");
  }

  const result = {
    flagged: false,
    reasons,
    sampleSize: rows.length,
    median: null,
    mad: null,
    band: null,
    deviationPercent: null,
    season: null,
  };

  // 3. Cold start: too little data for statistics.
  if (rows.length < cfg.minSamples) {
    if (cfg.coldStart === "review") reasons.push("insufficient_data");
    result.flagged = reasons.length > 0;
    return result;
  }

  // 4. Recency-weighted median and MAD.
  const weights = rows.map((r) => {
    const ageDays = (now.getTime() - new Date(r.createdAt).getTime()) / 86400000;
    return Math.pow(0.5, ageDays / cfg.halfLifeDays);
  });
  const items = rows.map((r, i) => ({ value: r.price, weight: weights[i] }));
  const median = weightedMedian(items);
  const mad = weightedMedian(items.map((i) => ({ value: Math.abs(i.value - median), weight: i.weight })));

  // |x - median| > k * MAD / 0.6745 is the same as modified z-score > k.
  const robustBand = mad > 0 ? (cfg.k * mad) / 0.6745 / median : 0;
  let band = Math.min(Math.max(robustBand, cfg.minBand), cfg.maxBand);

  const season = peakSeason(now);
  if (season) band *= cfg.seasonMultiplier;

  const deviation = Math.abs(price - median) / median;
  if (deviation > band) reasons.push("outside_band");

  result.flagged = reasons.length > 0;
  result.median = Math.round(median * 100) / 100;
  result.mad = Math.round(mad * 100) / 100;
  result.band = Math.round(band * 10000) / 100; // percent
  result.deviationPercent = Math.round(deviation * 10000) / 100;
  result.season = season ? season.label : null;
  return result;
}

module.exports = { validatePrice, weightedMedian, peakSeason };
