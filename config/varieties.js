// Single source of truth for flower varieties. Edit this list to match your
// interview findings. Used by validators (what's allowed) and by the app (dropdown).
const VARIETIES = [
  "Roses",
  "Chrysanthemum",
  "Gladiolus",
  "Carnation",
  "Lilies",
  "Anthurium",
  "Gerbera",
  "Baby's Breath",
  "Sunflower",
  "Calla Lily",
  "Alstroemeria",
  "Statice",
  "Aster",
  "Snapdragon",
  "Lisianthus",
];

/**
 * Yield figures for the land-based listing cap (Department of Agriculture formula):
 *
 *   Estimated harvest (stems)  = Net planting area (m²) × Plants per m² × Marketable stems per plant
 *   Estimated harvest (dozens) = Total stems ÷ 12
 *
 *   plantsPerSqm   : plant density (plants per square metre)
 *   stemsPerPlant  : marketable stems ONE plant gives in ONE harvest cycle
 *   cycleDays      : length of one harvest cycle. Sales made within the last
 *                    `cycleDays` still count against the farmer's land.
 *
 * !!! PLACEHOLDER VALUES !!!
 * Every entry below marked `placeholder: true` is a rough starting value, NOT official data.
 * Replace each number with the Department of Agriculture / BPI figures for Benguet, then
 * change `placeholder` to false. The API reports `placeholder: true` so the app can warn.
 */
const VARIETY_YIELD = {
  Roses: { plantsPerSqm: 6, stemsPerPlant: 8, cycleDays: 60, placeholder: true },
  Chrysanthemum: { plantsPerSqm: 48, stemsPerPlant: 1, cycleDays: 100, placeholder: true },
  Gladiolus: { plantsPerSqm: 25, stemsPerPlant: 1, cycleDays: 90, placeholder: true },
  Carnation: { plantsPerSqm: 30, stemsPerPlant: 3, cycleDays: 120, placeholder: true },
  Lilies: { plantsPerSqm: 40, stemsPerPlant: 1, cycleDays: 100, placeholder: true },
  Anthurium: { plantsPerSqm: 7, stemsPerPlant: 2, cycleDays: 90, placeholder: true },
  Gerbera: { plantsPerSqm: 7, stemsPerPlant: 5, cycleDays: 90, placeholder: true },
  "Baby's Breath": { plantsPerSqm: 3, stemsPerPlant: 8, cycleDays: 120, placeholder: true },
  Sunflower: { plantsPerSqm: 25, stemsPerPlant: 1, cycleDays: 70, placeholder: true },
  "Calla Lily": { plantsPerSqm: 10, stemsPerPlant: 3, cycleDays: 120, placeholder: true },
  Alstroemeria: { plantsPerSqm: 3, stemsPerPlant: 10, cycleDays: 90, placeholder: true },
  Statice: { plantsPerSqm: 6, stemsPerPlant: 8, cycleDays: 120, placeholder: true },
  Aster: { plantsPerSqm: 30, stemsPerPlant: 3, cycleDays: 100, placeholder: true },
  Snapdragon: { plantsPerSqm: 40, stemsPerPlant: 2, cycleDays: 100, placeholder: true },
  Lisianthus: { plantsPerSqm: 50, stemsPerPlant: 1, cycleDays: 120, placeholder: true },
};

// "roses " / "ROSES" -> "Roses". Unknown names are returned trimmed, so the
// validator can reject them.
const canonicalVariety = (input) => {
  if (typeof input !== "string") return input;
  const t = input.trim().toLowerCase();
  return VARIETIES.find((v) => v.toLowerCase() === t) || input.trim();
};

/** Yield figures for a variety, or null if it has none (then it can't be capped). */
const yieldFor = (variety) => VARIETY_YIELD[canonicalVariety(variety)] || null;

module.exports = { VARIETIES, VARIETY_YIELD, canonicalVariety, yieldFor };
