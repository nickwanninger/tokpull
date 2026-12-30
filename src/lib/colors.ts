// Categorical slots from the shared palette in index.css. The sidebar uses the
// same palette colors. Color follows the entity: model slots come from all-time
// spend rank, so a filter never repaints a model.
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `var(--series-${i})`);
export const OTHER = "var(--series-other)";

const LIGHTNESS_STEPS = [0, -0.1, 0.1];

/**
 * Color for a spend rank. Ranks after the palette slots step the hue by the
 * golden angle and cycle the lightness, so adjacent ranks look different.
 */
export function rankColor(rank: number): string {
  if (rank < SLOTS.length) return SLOTS[rank];
  const n = rank - SLOTS.length;
  const hue = (60 + n * 137.5) % 360;
  return `oklch(calc(var(--series-lightness) + ${LIGHTNESS_STEPS[n % LIGHTNESS_STEPS.length]}) 0.12 ${hue})`;
}

export const HARNESS_COLORS: Record<string, string> = {
  claude: SLOTS[1],
  codex: SLOTS[0],
  hermes: SLOTS[2],
  opencode: SLOTS[3],
  pi: SLOTS[6],
};

export const TOKEN_COLORS = {
  input: SLOTS[0],
  output: SLOTS[1],
  cache_read: SLOTS[2],
  cache_write: SLOTS[3],
} as const;

export const TOKEN_LABELS = {
  input: "Uncached input",
  output: "Output",
  cache_read: "Cache read",
  cache_write: "Cache write",
} as const;

export const harnessColor = (h: string) => HARNESS_COLORS[h] ?? OTHER;

// Sequential blue ramp for magnitude (heatmaps). Step 0 is the empty cell.
// Light and dark modes use separate steps; see --seq-* in index.css.
export const SEQ = [0, 1, 2, 3, 4, 5, 6].map((i) => `var(--seq-${i})`);

/** Color step 1–6 for a value, by quantile among nonzero values. */
export function quantizer(values: number[]) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  const cuts = [1, 2, 3, 4, 5].map((i) => sorted[Math.floor((sorted.length * i) / 6)] ?? Infinity);
  return (v: number) => (v <= 0 ? SEQ[0] : SEQ[1 + cuts.filter((c) => v >= c).length]);
}

export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "unknown"] as const;
export const LEVEL_COLORS: Record<string, string> = {
  off: SEQ[1],
  minimal: SEQ[2],
  low: SEQ[3],
  medium: SEQ[4],
  high: SEQ[5],
  xhigh: SEQ[6],
  unknown: OTHER,
};

// Benchmark charts color by lab, as in priceperf. Matched by substring of the AA creator name.
const LAB_COLORS: [string, string][] = [
  ["openai", SLOTS[0]],
  ["anthropic", SLOTS[1]],
  ["google", SLOTS[2]],
  ["xai", SLOTS[6]],
  ["moonshot", SLOTS[4]],
  ["kimi", SLOTS[4]],
  ["mistral", SLOTS[3]],
  ["meta", SLOTS[7]],
];
const LAB_FALLBACK = [SLOTS[5], SLOTS[3], SLOTS[4], SLOTS[6], SLOTS[7]];

/** Color for an AA model creator. Labs not in the list get a stable hashed slot. */
export function labColor(creator: string): string {
  const name = creator.toLowerCase();
  for (const [lab, color] of LAB_COLORS) if (name.includes(lab)) return color;
  let hash = 0;
  for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return LAB_FALLBACK[hash % LAB_FALLBACK.length];
}
