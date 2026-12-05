// backend/utils/landCap.js
//
// Anti-manipulation: a farmer can only offer as many dozens as their land can grow.
//
// Department of Agriculture formula (per harvest cycle):
//   stems  = net planting area (m²) × plants per m² × marketable stems per plant
//   dozens = stems ÷ 12
//
// A farmer may grow several varieties on the same land, so the cap is checked as LAND USED:
//   land one dozen needs (m²) = 12 ÷ (plants per m² × stems per plant)
//   land used = Σ (dozens on the market + dozens sold this cycle) × land one dozen needs
// and land used may not exceed the farmer's net planting area.
// With a single variety this is exactly the formula above: max dozens = area × plants × stems ÷ 12.
const Listing = require("../models/Listing");
const Deal = require("../models/Deal");
const { VARIETY_YIELD, yieldFor } = require("../config/varieties");

const round2 = (n) => Math.round(n * 100) / 100;

// Share of the farm (from the Farmer ID) that is actually planted, after paths, sheds, etc.
// 1 = the whole recorded area. Set PLANTABLE_AREA_RATIO (e.g. 0.8) if DA guidance gives one.
const plantableRatio = () => {
  const r = Number(process.env.PLANTABLE_AREA_RATIO);
  return r > 0 && r <= 1 ? r : 1;
};

/** Net planting area in m², or null if the farmer has no verified farm size yet. */
const netAreaOf = (farmer) =>
  farmer && farmer.farmArea > 0 ? farmer.farmArea * plantableRatio() : null;

/** m² of land one dozen of this variety needs, or null if there's no yield data. */
function sqmPerDozen(variety) {
  const y = yieldFor(variety);
  if (!y || !(y.plantsPerSqm > 0) || !(y.stemsPerPlant > 0)) return null;
  return 12 / (y.plantsPerSqm * y.stemsPerPlant);
}

/** The DA formula as written: dozens one harvest cycle of `areaSqm` can give. */
function estimatedHarvestDozens(areaSqm, variety) {
  const y = yieldFor(variety);
  if (!y) return null;
  return Math.floor((areaSqm * y.plantsPerSqm * y.stemsPerPlant) / 12);
}

const longestCycleDays = () =>
  Math.max(...Object.values(VARIETY_YIELD).map((y) => y.cycleDays || 0), 0);

/**
 * Land the farmer is already using (m²):
 *  - every ACTIVE sell listing (dozens still on the market), and
 *  - every ACCEPTED deal where they were the farmer, accepted within that variety's
 *    harvest cycle (dozens already sold from this cycle's harvest).
 * Fulfilled/cancelled listings don't count; their sales are counted through the deals.
 */
async function getLandUsage(farmerId, { excludeListingId = null } = {}) {
  const listingFilter = { postedBy: farmerId, type: "sell", status: "active" };
  if (excludeListingId) listingFilter._id = { $ne: excludeListingId };

  const since = new Date(Date.now() - longestCycleDays() * 24 * 60 * 60 * 1000);

  const [listings, deals] = await Promise.all([
    Listing.find(listingFilter).select("flowerVariety quantity").lean(),
    Deal.find({ farmer: farmerId, status: "accepted", respondedAt: { $gte: since } })
      .select("flowerVariety volume respondedAt")
      .lean(),
  ]);

  const byVariety = {};
  const add = (variety, field, dozens) => {
    const row = (byVariety[variety] ||= { listedDozens: 0, soldDozens: 0, usedSqm: 0 });
    row[field] += dozens;
    row.usedSqm += dozens * (sqmPerDozen(variety) || 0);
  };

  listings.forEach((l) => add(l.flowerVariety, "listedDozens", l.quantity));

  deals.forEach((d) => {
    const y = yieldFor(d.flowerVariety);
    if (!y) return;
    const cycleStart = Date.now() - y.cycleDays * 24 * 60 * 60 * 1000;
    if (new Date(d.respondedAt).getTime() >= cycleStart)
      add(d.flowerVariety, "soldDozens", d.volume);
  });

  const usedSqm = Object.values(byVariety).reduce((sum, r) => sum + r.usedSqm, 0);
  Object.values(byVariety).forEach((r) => {
    r.listedDozens = round2(r.listedDozens);
    r.soldDozens = round2(r.soldDozens);
    r.usedSqm = round2(r.usedSqm);
  });

  return { usedSqm, byVariety };
}

/**
 * Can this farmer put `addDozens` more of `variety` on the market?
 * `excludeListingId` leaves one listing out of the current usage (use it when that listing is
 * being edited, and pass its NEW quantity as addDozens).
 *
 * Returns { ok, code?, message?, ...numbers }. Codes:
 *   FARM_AREA_MISSING : no verified farm size on the account yet
 *   NO_YIELD_DATA     : the variety has no entry in config/varieties.js
 *   LAND_CAP_EXCEEDED : it doesn't fit
 */
async function checkLandCap(farmer, { variety, addDozens, excludeListingId = null }) {
  const netArea = netAreaOf(farmer);
  if (!netArea) {
    return {
      ok: false,
      code: "FARM_AREA_MISSING",
      message:
        "Your farm size from your Farmer ID hasn't been recorded yet, so you can't sell yet. Please contact an administrator.",
    };
  }

  const perDozen = sqmPerDozen(variety);
  if (!perDozen) {
    return {
      ok: false,
      code: "NO_YIELD_DATA",
      message: `There is no yield data for ${variety} yet, so it can't be listed. Please contact an administrator.`,
    };
  }

  const { usedSqm } = await getLandUsage(farmer._id, { excludeListingId });
  const neededSqm = addDozens * perDozen;
  const remainingSqm = Math.max(netArea - usedSqm, 0);
  const remainingDozens = Math.floor(remainingSqm / perDozen + 1e-9);

  const numbers = {
    variety,
    netPlantingAreaSqm: round2(netArea),
    usedSqm: round2(usedSqm),
    neededSqm: round2(neededSqm),
    remainingSqm: round2(remainingSqm),
    maxDozensPerCycle: estimatedHarvestDozens(netArea, variety), // whole farm, this variety only
    remainingDozens, // what still fits, after what's already listed or sold
    placeholderYieldData: Boolean(yieldFor(variety).placeholder),
  };

  // Tiny tolerance so rounding never blocks a quantity the app said was allowed.
  if (usedSqm + neededSqm > netArea + 1e-6) {
    return {
      ok: false,
      code: "LAND_CAP_EXCEEDED",
      message: `Your farm can support about ${remainingDozens} more dozen ${variety} this harvest cycle (based on the land size on your Farmer ID and what you have already listed or sold).`,
      ...numbers,
    };
  }
  return { ok: true, ...numbers };
}

/**
 * Checks a deal (proposed or about to be accepted) against the farmer's land.
 * When the deal comes from the farmer's own active sell listing of the same variety, the sold
 * dozens move from "listed" to "sold", so only the part beyond the listing's quantity is new.
 */
async function checkDealLandCap(farmer, { flowerVariety, volume, listing }) {
  const fromOwnListing =
    listing &&
    listing.type === "sell" &&
    listing.status === "active" &&
    String(listing.postedBy) === String(farmer._id) &&
    listing.flowerVariety === flowerVariety;

  if (!fromOwnListing) return checkLandCap(farmer, { variety: flowerVariety, addDozens: volume });

  const left = remainingAfterSale(listing.quantity, volume);
  return checkLandCap(farmer, {
    variety: flowerVariety,
    addDozens: volume + left,
    excludeListingId: listing._id,
  });
}

/** Dozens left on a listing after a sale. Below 1 dozen the listing is treated as sold out. */
function remainingAfterSale(listingQuantity, soldDozens) {
  const left = round2(listingQuantity - soldDozens);
  return left >= 1 ? left : 0;
}

/** The farmer's capacity per variety, for the app ("you can still post N dozen roses"). */
async function getCapacitySummary(farmer) {
  const netArea = netAreaOf(farmer);
  const { usedSqm, byVariety } = await getLandUsage(farmer._id);
  const remainingSqm = netArea ? Math.max(netArea - usedSqm, 0) : 0;

  const varieties = Object.entries(VARIETY_YIELD).map(([variety, y]) => {
    const perDozen = sqmPerDozen(variety);
    return {
      variety,
      plantsPerSqm: y.plantsPerSqm,
      stemsPerPlant: y.stemsPerPlant,
      cycleDays: y.cycleDays,
      placeholder: Boolean(y.placeholder),
      maxDozensPerCycle: netArea ? estimatedHarvestDozens(netArea, variety) : 0,
      remainingDozens: netArea && perDozen ? Math.floor(remainingSqm / perDozen + 1e-9) : 0,
      ...(byVariety[variety] || { listedDozens: 0, soldDozens: 0, usedSqm: 0 }),
    };
  });

  return {
    farmAreaSqm: farmer.farmArea || null,
    plantableAreaRatio: plantableRatio(),
    netPlantingAreaSqm: netArea ? round2(netArea) : null,
    usedSqm: round2(usedSqm),
    remainingSqm: round2(remainingSqm),
    varieties,
  };
}

module.exports = {
  sqmPerDozen,
  estimatedHarvestDozens,
  getLandUsage,
  checkLandCap,
  checkDealLandCap,
  remainingAfterSale,
  getCapacitySummary,
};
