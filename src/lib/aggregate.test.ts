import { expect, test } from "bun:test";
import { groups, tokenMix } from "./aggregate";
import { DEFAULT_FILTERS } from "./state";
import type { TimelinePoint } from "./types";

const point = (patch: Partial<TimelinePoint>): TimelinePoint => ({
  date: "2026-01-01",
  harness: "claude",
  host: "local",
  model: "m",
  recorded_cost_usd: 0,
  priced_estimate_usd: 0,
  tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
  session_ids: [],
  unpriced_observations: 0,
  verification_observations: 0,
  snapshot_observations: 0,
  inferred_token_cost_usd: 0,
  ...patch,
});

const zero = { input: 0, output: 0, cache_read: 0, cache_write: 0, unallocated: 0 };

// Ported from the old dashboard tests (test_table_cost_filters).
test("token mix follows the cost mode", () => {
  const rows = [
    point({
      tokens: { input: 1, output: 2, cache_read: 3, cache_write: 4, total: 10 },
      token_cost_usd: { recorded: { ...zero, input: 1, unallocated: 5 }, estimated: { ...zero, input: 2 } },
    }),
  ];
  const combined = tokenMix(rows, "combined");
  expect(combined.costs.input).toBe(3);
  expect(combined.costs.unallocated).toBe(5);
  expect(combined.partial).toBe(true);
  expect(combined.total).toBe(10);

  const recorded = tokenMix(rows, "recorded");
  expect(recorded.costs.input).toBe(1);
  expect(recorded.partial).toBe(true);

  const estimated = tokenMix(rows, "estimated");
  expect(estimated.costs.input).toBe(2);
  expect(estimated.costs.unallocated).toBe(0);
  expect(estimated.partial).toBe(false);

  rows[0].inferred_token_cost_usd = 1;
  expect(tokenMix(rows, "recorded").inferred).toBe(true);
  expect(tokenMix(rows, "estimated").inferred).toBe(false);

  const empty = tokenMix([], "combined");
  expect(empty.total).toBe(0);
  expect(Object.values(empty.costs).every(Number.isFinite)).toBe(true);
});

test("points without cost detail count as unallocated", () => {
  const rows = [point({ recorded_cost_usd: 2, priced_estimate_usd: 1 })];
  expect(tokenMix(rows, "combined").costs.unallocated).toBe(3);
  expect(tokenMix(rows, "recorded").costs.unallocated).toBe(2);
});

test("groups fill empty buckets and skip undated points", () => {
  const points = [
    point({ date: "2026-01-05" }),
    point({ date: "2026-03-10" }),
    point({ date: null }),
  ];
  const ds = { first: "2026-01-05", last: "2026-03-10" };
  const month = groups(points, DEFAULT_FILTERS, ds);
  expect(month.map((b) => b.date)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
  expect(month[1].rows).toEqual([]);
  // 2026-01-05 is a Monday; weeks start on Monday.
  const week = groups(points, { ...DEFAULT_FILTERS, grain: "week" }, ds);
  expect(week[0].date).toBe("2026-01-05");
  expect(week.length).toBe(10);
});
