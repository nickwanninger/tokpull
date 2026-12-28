import { expect, test } from "bun:test";
import { monthlyFee } from "./subscriptions";

// Ported from the old dashboard's fee rules.
test("fees prorate by calendar day and keep unknown fees unknown", () => {
  const periods = [
    { start: "2026-01-01", end: "2026-09-15", payer: "self" as const, monthly_usd: 30 },
    { start: "2026-09-16", end: null, payer: "work" as const, monthly_usd: null },
  ];
  expect(monthlyFee(periods, "self", "2026-02-01")).toBe(30);
  expect(monthlyFee(periods, "self", "2026-09-01")).toBeCloseTo(15);
  expect(monthlyFee(periods, "work", "2026-10-01")).toBeNull();
  expect(monthlyFee(periods, "all", "2026-09-01")).toBeNull();
  expect(monthlyFee(periods, "self", "2026-10-01")).toBe(0);
  expect(monthlyFee([{ start: null, end: null, payer: "self", monthly_usd: 20 }], "self", "2026-01-01")).toBeNull();
});
