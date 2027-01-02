import { providerForCreator } from "./providers";

// Categorical slots from the shared palette in index.css. The sidebar uses the
// same palette colors. Known models use their provider color family; other
// models fall back to all-time spend rank slots so filters never repaint them.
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
  antigravity: "var(--provider-openai)",
  claude: "var(--provider-anthropic)",
  codex: "var(--provider-google)",
  hermes: SLOTS[5],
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

export const HARNESS_LABELS: Record<string, string> = {
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  hermes: "Hermes",
  opencode: "OpenCode",
  pi: "Pi",
};

export const harnessColor = (h: string) => HARNESS_COLORS[h] ?? OTHER;
export const harnessLabel = (h: string) => HARNESS_LABELS[h] ?? h;

// Sequential blue ramp for magnitude (heatmaps). Step 0 is the empty cell.
// Light and dark modes use separate steps; see --seq-* in index.css.
export const SEQ = [0, 1, 2, 3, 4, 5, 6].map((i) => `var(--seq-${i})`);

/** Seven-step sequential ramp (step 0 is empty) built from one accent color. */
export function colorRamp(color: string): readonly string[] {
  return [
    SEQ[0],
    `color-mix(in oklch, ${color} 22%, var(--heatmap-low))`,
    `color-mix(in oklch, ${color} 42%, var(--heatmap-low))`,
    `color-mix(in oklch, ${color} 64%, var(--heatmap-low))`,
    `color-mix(in oklch, ${color} 84%, var(--heatmap-low))`,
    color,
    `color-mix(in oklch, ${color} 72%, var(--heatmap-high))`,
  ];
}

/** Color step 1–6 for a value, by quantile among nonzero values. */
export function quantizerFor(values: number[], ramp: readonly string[]) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  const cuts = [1, 2, 3, 4, 5].map((i) => sorted[Math.floor((sorted.length * i) / 6)] ?? Infinity);
  return (v: number) => (v <= 0 ? ramp[0] : ramp[1 + cuts.filter((c) => v >= c).length]);
}

export function quantizer(values: number[]) {
  return quantizerFor(values, SEQ);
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

// Fallback palette for Artificial Analysis creators not in the provider table.
const LAB_FALLBACK = [SLOTS[5], SLOTS[3], SLOTS[4], SLOTS[6], SLOTS[7]];

/** Color for an AA model creator. Unknown labs get a stable hashed slot. */
export function labColor(creator: string): string {
  const provider = providerForCreator(creator);
  if (provider) return provider.color;
  const name = creator.toLowerCase();
  let hash = 0;
  for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return LAB_FALLBACK[hash % LAB_FALLBACK.length];
}
