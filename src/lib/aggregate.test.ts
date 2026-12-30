import { expect, test } from "bun:test";
import { cacheHitBuckets, cacheHitRates, groups, tokenMix } from "./aggregate";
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

test("cache hit rates use prompt counts and keep zeros distinct from gaps", () => {
  const rows = [
    point({ tokens: { input: 0, output: 2, cache_read: 80, cache_write: 10, total: 92 } }),
    point({ host: "remote", tokens: { input: 10, output: 50, cache_read: 0, cache_write: 0, total: 60 } }),
    point({ model: "cold", tokens: { input: 100, output: 10, cache_read: 0, cache_write: 0, total: 110 } }),
    point({ date: "2026-01-03", tokens: { input: 0, output: 1, cache_read: 0, cache_write: 0, total: 1 } }),
    point({ date: null, tokens: { input: 100, output: 0, cache_read: 0, cache_write: 0, total: 100 } }),
  ];
  const { buckets } = cacheHitBuckets(rows, DEFAULT_FILTERS, { first: "2026-01-01", last: "2026-01-03" });
  const { periods, overall } = cacheHitRates(buckets);

  expect(overall).toBe(40);
  expect(periods.map(({ rates }) => [...rates])).toEqual([
    [["m", 80], ["cold", 0]],
    [],
    [],
  ]);
  expect(cacheHitRates([]).overall).toBeNull();
});

test("cache hit buckets adapt to the range and keep partial periods", () => {
  const bounds = { first: "2026-03-01", last: "2036-12-31" };
  const filters = { ...DEFAULT_FILTERS, from: "2026-03-01" };
  const rows = [point({ date: "2026-03-08" }), point({ date: "2026-04-06" })];

  const daily = cacheHitBuckets(rows, { ...filters, to: "2026-04-04" }, bounds);
  expect(daily.hoursPerPoint).toBe(24);
  expect(daily.buckets).toHaveLength(35);

  const subdivided = cacheHitBuckets(rows, { ...filters, to: "2026-04-06" }, bounds);
  expect(subdivided.hoursPerPoint).toBe(48);
  expect(subdivided.buckets).toHaveLength(19);
  expect(subdivided.buckets[3]).toEqual({ date: "2026-03-07", end: "2026-03-08", rows: [rows[0]] });
  expect(subdivided.buckets.at(-1)).toEqual({ date: "2026-04-06", end: "2026-04-06", rows: [rows[1]] });

  const history = cacheHitBuckets(rows, filters, bounds);
  expect(history.buckets.length).toBeLessThanOrEqual(35);
  expect(history.buckets.at(-1)?.end).toBe(bounds.last);
});

test("short cache ranges use hourly counts when available", () => {
  const bounds = { first: "2026-03-07", last: "2026-03-09" };
  const filters = { ...DEFAULT_FILTERS, from: bounds.first, to: bounds.last };
  const rows = [
    { ...point({ date: "2026-03-08" }), hour: 3, tokens: { input: 2, cache_read: 6, cache_write: 0 } },
    { ...point({ date: "2026-03-08" }), hour: 5, tokens: { input: 0, cache_read: 3, cache_write: 1 } },
  ];

  const hourly = cacheHitBuckets([], filters, bounds, () => rows);
  expect(hourly.hoursPerPoint).toBe(3);
  expect(hourly.buckets).toHaveLength(24);
  expect(hourly.buckets[9]).toEqual({ date: "2026-03-08T03:00:00.000Z", end: "2026-03-08T06:00:00.000Z", rows });
  expect(cacheHitRates(hourly.buckets).periods[9].rates.get("m")).toBe(75);
  expect(cacheHitBuckets([], filters, bounds, () => []).hoursPerPoint).toBe(24);
});
