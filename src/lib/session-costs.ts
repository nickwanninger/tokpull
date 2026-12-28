import { spendOf, type CostMode } from "./aggregate";
import type { SessionRow } from "./types";

const ranges = [
  { id: "negative", label: "< $0" },
  { id: "zero", label: "$0" },
  { id: "cents", label: "< $0.10" },
  { id: "under-dollar", label: "$0.10–<$1" },
  { id: "under-five", label: "$1–<$5" },
  { id: "under-twenty", label: "$5–<$20" },
  { id: "twenty-plus", label: "$20+" },
  { id: "unknown", label: "No known cost" },
] as const;

type CostRangeId = (typeof ranges)[number]["id"];
export type SessionCostBin = (typeof ranges)[number] & { sessions: SessionRow[]; spend: number };

function hasCost(s: SessionRow, mode: CostMode) {
  const recorded = s.has_recorded_cost ?? s.recorded_cost_usd !== 0;
  const estimated = s.has_estimated_cost ?? s.priced_estimate_usd !== 0;
  if (mode === "recorded") return recorded;
  if (mode === "estimated") return estimated;

  // Older summaries do not identify the source of a priced zero.
  const legacyPriced = s.has_recorded_cost === undefined && s.has_estimated_cost === undefined
    && s.models.length > 0 && s.unpriced_observations === 0;
  return recorded || estimated || legacyPriced;
}

function rangeOfCost(amount: number): CostRangeId {
  if (amount < 0) return "negative";
  if (amount === 0) return "zero";
  if (amount < 0.1) return "cents";
  if (amount < 1) return "under-dollar";
  if (amount < 5) return "under-five";
  if (amount < 20) return "under-twenty";
  return "twenty-plus";
}

export function sessionCostBins(sessions: SessionRow[], mode: CostMode): SessionCostBin[] {
  const bins = new Map<CostRangeId, SessionCostBin>(
    ranges.map((range) => [range.id, { ...range, sessions: [], spend: 0 }]),
  );
  const spend = spendOf(mode);
  for (const session of sessions) {
    const amount = spend(session);
    const id = hasCost(session, mode) ? rangeOfCost(Number(amount.toFixed(12))) : "unknown";
    const bin = bins.get(id)!;
    bin.sessions.push(session);
    bin.spend += amount;
  }
  return [...bins.values()].filter((bin) => bin.sessions.length || (bin.id !== "unknown" && bin.id !== "negative"));
}
