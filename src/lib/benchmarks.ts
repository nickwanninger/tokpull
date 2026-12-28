// Put filtered spend on Artificial Analysis model variants.
//
// Spend comes from the timeline per model. The effort split comes from
// request counts in the thinking timeline: a model's spend divides by the
// share of its requests at each level. Requests at different levels do not
// cost the same, so this split is approximate.
import { sum } from "./aggregate";
import type { BenchmarkModel, Benchmarks, ThinkingPoint } from "./types";

/** tokpull thinking level -> AA effort. "unknown" has no AA effort. */
const LEVEL_EFFORT: Record<string, string> = {
  off: "none",
  none: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

export type Reason = "placed" | "unmatched" | "no-score" | "no-effort";

export const REASON_LABELS: Record<Exclude<Reason, "placed">, string> = {
  unmatched: "No AA model with this name",
  "no-score": "AA has no score for this index",
  "no-effort": "Unknown effort, or AA has no score at this effort",
};

export interface Placement {
  model: string;
  level: string;
  spend: number;
  requests: number;
  reason: Reason;
  variant?: BenchmarkModel;
}

/** Families with their scored variants for one index. */
export function familyIndex(bench: Benchmarks, index: string) {
  const families = new Map<string, BenchmarkModel[]>();
  for (const m of bench.models) {
    if (m.scores[index] === undefined) continue;
    (families.get(m.family) ?? families.set(m.family, []).get(m.family)!).push(m);
  }
  return families;
}

/**
 * Split each model's spend by effort level and find the AA variant for each
 * part. A family whose only scored variant has no effort in its AA name takes
 * all levels, because AA lists no other configuration for it. A variant at a
 * named effort (for example Max) does not stand in for other levels.
 */
export function place(
  spendByModel: Map<string, number>,
  thinking: ThinkingPoint[],
  bench: Benchmarks,
  families: Map<string, BenchmarkModel[]>,
): Placement[] {
  const levels = new Map<string, Map<string, number>>();
  for (const t of thinking) {
    const byLevel = levels.get(t.model) ?? levels.set(t.model, new Map()).get(t.model)!;
    byLevel.set(t.level, (byLevel.get(t.level) ?? 0) + t.requests);
  }
  const out: Placement[] = [];
  for (const [model, spend] of spendByModel) {
    const family = bench.matches[model];
    const variants = family ? families.get(family) : undefined;
    const byLevel = levels.get(model);
    const total = byLevel ? sum([...byLevel.values()], (v) => v) : 0;
    const parts: [string, number, number][] = total
      ? [...byLevel!].map(([level, requests]) => [level, (spend * requests) / total, requests])
      : [["unknown", spend, 0]];
    for (const [level, part, requests] of parts) {
      const row = { model, level, spend: part, requests };
      if (!family) out.push({ ...row, reason: "unmatched" });
      else if (!variants?.length) out.push({ ...row, reason: "no-score" });
      else {
        const variant =
          variants.length === 1 && variants[0].effort === "default" ? variants[0] : variants.find((v) => v.effort === LEVEL_EFFORT[level]);
        out.push(variant ? { ...row, reason: "placed", variant } : { ...row, reason: "no-effort" });
      }
    }
  }
  return out;
}

/** Variants that no other variant beats on both cost and score. Sorted by cost. */
export function frontier(models: BenchmarkModel[], index: string) {
  const sorted = models
    .filter((m) => m.cost_per_task !== null && m.scores[index] !== undefined)
    .sort((a, b) => a.cost_per_task! - b.cost_per_task! || b.scores[index] - a.scores[index]);
  const out: BenchmarkModel[] = [];
  for (const m of sorted) if (!out.length || m.scores[index] > out.at(-1)!.scores[index]) out.push(m);
  return out;
}

/** Spend-weighted score and cost per task of the placed spend. */
export function weighted(placements: Placement[], index: string) {
  const placed = placements.filter((p) => p.reason === "placed" && p.spend > 0);
  const spend = sum(placed, (p) => p.spend);
  const costed = placed.filter((p) => p.variant!.cost_per_task !== null);
  const costSpend = sum(costed, (p) => p.spend);
  return {
    spend,
    score: spend ? sum(placed, (p) => p.spend * p.variant!.scores[index]) / spend : null,
    cost: costSpend ? sum(costed, (p) => p.spend * p.variant!.cost_per_task!) / costSpend : null,
  };
}

/** The cheapest frontier variant that scores at least `score` and costs less than `cost`. */
export function cheaperAlternative(front: BenchmarkModel[], index: string, score: number, cost: number) {
  return front.find((m) => m.scores[index] >= score && m.cost_per_task! < cost);
}

/** Short effort label for charts. */
export const effortLabel = (effort: string) => (effort === "none" ? "non-reasoning" : effort === "default" ? "" : effort);
