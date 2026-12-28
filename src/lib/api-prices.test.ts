import { expect, test } from "bun:test";
import { estimateReplacementCost, mixOf, rateAxis, ratesFor, workloadRate, type PriceModel } from "./api-prices";

test("the selected context and service determine the four rates", () => {
  const model: PriceModel = {
    id: "sample",
    release_date: null,
    overridden: false,
    services: {
      standard: [
        { minimum_context: 0, rates: [1, 3, 0, 2], cache_write_1h: 4 },
        { minimum_context: 128001, rates: [2, 6, 0, 2], cache_write_1h: null },
      ],
    },
  };
  expect(ratesFor(model, "standard", 128000, true)).toEqual([1, 3, 0, 4]);
  expect(ratesFor(model, "standard", 128001, true)).toEqual([2, 6, 0, null]);
  expect(ratesFor(model, "batch", 32000, false)).toEqual([null, null, null, null]);
});

test("the workload uses one rate for each token and keeps missing rates distinct from zero", () => {
  const mix = mixOf([{ input: 20, output: 20, cache_read: 40, cache_write: 20, total: 100 }])!;
  expect(mix).toEqual({ output: 20, read: 50, write: 25 });
  expect(workloadRate([2, 9, 0, 4], mix)).toBeCloseTo(3);
  expect(workloadRate([2, 9, null, 4], mix)).toBeNull();
  expect(workloadRate([2, null, null, null], { output: 0, read: 0, write: 0 })).toBe(2);
});

test("the linear scale includes zero and uses equal distances for equal rate changes", () => {
  const axis = rateAxis([[0, 4, 8, null]], "linear");
  expect(axis.ticks).toEqual([0, 4, 8]);
  expect([0, 2, 4, 8].map(axis.position)).toEqual([0, 0.25, 0.5, 1]);
  expect(rateAxis([[null, 0, null, null]], "linear").position(0)).toBe(0);
});

test("the log scale includes the positive rate range", () => {
  const axis = rateAxis([[0, 0.01, 1, null]], "log");
  expect(axis.ticks).toEqual([0.01, 0.1, 1]);
  expect(axis.position(0.1)).toBe(0.5);
});

test("both axes use the page rates as their upper bound", () => {
  const rates = [[0, 0.12, 18.5, null]] satisfies [number | null, number | null, number | null, number | null][];
  const linear = rateAxis(rates, "linear");
  const log = rateAxis(rates, "log");
  expect(linear.ticks).toEqual([0, 9.25, 18.5]);
  expect(log.ticks).toEqual([0.12, 1, 10, 18.5]);
  expect(log.position(0.12)).toBe(0);
  expect(log.position(18.5)).toBe(1);
  expect(rateAxis([[0, 4, null, null]], "log").position(4)).toBe(0.5);
});

test("replacement cost preserves generation and uses input rates for missing cache rates", () => {
  const tokens = { input: 1_000_000, output: 500_000, cache_read: 2_000_000, cache_write: 1_000_000, total: 4_500_000 };
  expect(estimateReplacementCost(tokens, [2, 8, 0, null])).toBe(8);
  expect(estimateReplacementCost(tokens, [2, 8, 1, 3])).toBe(11);
  expect(estimateReplacementCost(tokens, [2, null, 1, 3])).toBeNull();
});
