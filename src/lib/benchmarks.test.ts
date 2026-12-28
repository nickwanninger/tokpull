import { expect, test } from "bun:test";
import { cheaperAlternative, familyIndex, frontier, place, weighted } from "./benchmarks";
import type { BenchmarkModel, Benchmarks, ThinkingPoint } from "./types";

const variant = (id: string, family: string, effort: string, score: number | undefined, cost: number | null): BenchmarkModel => ({
  id,
  name: id,
  family,
  family_name: family,
  creator: "c",
  effort,
  release_date: null,
  cost_per_task: cost,
  scores: score === undefined ? {} : { intelligence: score },
});

const bench: Benchmarks = {
  source: "",
  status: "cache",
  fetched_at: 0,
  intelligence_index_version: "5",
  warnings: [],
  indices: [{ id: "intelligence", label: "Intelligence Index" }],
  models: [
    variant("opus-medium", "opus", "medium", 48, 2.5),
    variant("opus-high", "opus", "high", 52, 3.5),
    variant("opus-max", "opus", "max", 59, 10),
    variant("flash", "flash", "default", 28, 0.5),
    variant("coder", "coder", "high", undefined, 1),
    variant("old-max", "old", "max", 44, 12),
  ],
  matches: { "claude-opus": "opus", "flash-1": "flash", coder: "coder", "old-opus": "old" },
};

const think = (model: string, level: string, requests: number): ThinkingPoint => ({
  date: "2026-01-01",
  harness: "claude",
  host: "local",
  model,
  level,
  requests,
});

test("spend splits by request share and lands on the matching effort", () => {
  const families = familyIndex(bench, "intelligence");
  const spend = new Map([
    ["claude-opus", 100],
    ["flash-1", 10],
    ["coder", 5],
    ["mystery", 7],
    ["old-opus", 4],
  ]);
  const thinking = [think("claude-opus", "medium", 3), think("claude-opus", "high", 1), think("claude-opus", "unknown", 1), think("flash-1", "low", 2), think("old-opus", "medium", 1)];
  const rows = place(spend, thinking, bench, families);
  const by = (model: string, level: string) => rows.find((r) => r.model === model && r.level === level)!;
  expect(by("claude-opus", "medium")).toMatchObject({ spend: 60, reason: "placed", variant: { id: "opus-medium" } });
  expect(by("claude-opus", "high")).toMatchObject({ spend: 20, reason: "placed", variant: { id: "opus-high" } });
  expect(by("claude-opus", "unknown")).toMatchObject({ spend: 20, reason: "no-effort" });
  // One scored variant takes every level.
  expect(by("flash-1", "low")).toMatchObject({ spend: 10, variant: { id: "flash" } });
  // A single variant at a named effort does not take other levels.
  expect(by("old-opus", "medium").reason).toBe("no-effort");
  expect(by("coder", "unknown").reason).toBe("no-score");
  expect(by("mystery", "unknown").reason).toBe("unmatched");

  const w = weighted(rows, "intelligence");
  expect(w.spend).toBe(90);
  expect(w.score).toBeCloseTo((60 * 48 + 20 * 52 + 10 * 28) / 90);
});

test("frontier keeps variants that nothing beats on cost and score", () => {
  const front = frontier(bench.models, "intelligence");
  expect(front.map((m) => m.id)).toEqual(["flash", "opus-medium", "opus-high", "opus-max"]);
  // old-max costs more than opus-max and scores lower.
  expect(frontier([...bench.models, variant("bad", "x", "high", 40, 5)], "intelligence").map((m) => m.id)).not.toContain("bad");
  expect(cheaperAlternative(front, "intelligence", 50, 10)?.id).toBe("opus-high");
  expect(cheaperAlternative(front, "intelligence", 50, 3)).toBeUndefined();
});
