import { expect, test } from "bun:test";
import { chartModels, fitRange, linearTicks, makePlot, plotDomains, plotFrontier, unreleasedModelIds, zoomRange } from "./benchmark-plot";
import type { Placement } from "./benchmarks";
import type { BenchmarkModel } from "./types";

function model(id: string, family: string, date: string | null, score: number, cost: number | null, effort = "default"): BenchmarkModel {
  return { id, name: id, family, family_name: family, release_date: date, scores: { intelligence: score }, cost_per_task: cost, effort, creator: "OpenAI" };
}

test("only known releases after the selected end date are dimmed", () => {
  const models = [
    model("earlier", "A", "2026-01-01", 10, 1),
    model("same day", "B", "2026-02-01", 11, 1),
    model("later", "C", "2026-02-02", 12, 1),
    model("unknown", "D", null, 13, 1),
    model("invalid", "E", "invalid", 14, 1),
  ];
  expect([...unreleasedModelIds(models, "2026-02-01")]).toEqual(["later"]);
  expect(unreleasedModelIds(models, "").size).toBe(0);
});

test("release date keeps the highest available effort per family and date", () => {
  const models = [
    model("A high", "A", "2026-01-01", 20, null, "high"),
    model("A low", "A", "2026-01-01", 14, 0.5, "low"),
    model("A later", "A", "2026-02-01", 22, 1, "low"),
    model("B", "B", "invalid", 23, 0, "low"),
  ];
  expect(chartModels(models, "intelligence", "date", "score").map((m) => m.id)).toEqual(["A high", "A later"]);
  expect(chartModels(models, "intelligence", "date", "score-per-cost").map((m) => m.id)).toEqual(["A low", "A later"]);
  expect(chartModels(models, "intelligence", "cost", "score", true).map((m) => m.id)).toEqual(["A low", "A later"]);
});

test("release records keep same-day ties and exclude later ties", () => {
  const models = [
    model("A", "A", "2026-01-01", 10, 1),
    model("B", "B", "2026-01-01", 10, 1),
    model("C", "C", "2026-02-01", 10, 1),
    model("D", "D", "2026-03-01", 12, 1),
  ];
  const { points } = makePlot(models, [], new Set(), "intelligence", "date", "score", false);
  expect(plotFrontier(points, "intelligence", "date").map((p) => p.model.id)).toEqual(["A", "B", "D"]);
});

test("the plot retains variant spend and counts spend outside the current axes", () => {
  const a = model("A", "A", "2026-01-01", 10, 1);
  const b = model("B", "B", "2026-01-01", 11, null);
  const parts: Placement[] = [
    { model: "a", level: "high", requests: 3, spend: 4, reason: "placed", variant: a },
    { model: "b", level: "high", requests: 1, spend: 2, reason: "placed", variant: b },
    { model: "c", level: "unknown", requests: 1, spend: 1, reason: "unmatched" },
  ];
  const result = makePlot([a, b], parts, new Set(["A"]), "intelligence", "cost", "score", false);
  expect(result.points.map((p) => [p.model.id, p.spend, p.radius])).toEqual([["A", 4, 22]]);
  expect(result.total).toBe(7);
  expect(result.unplotted).toBe(3);
  expect(plotDomains(result.points, "cost", true).x.map(Math.exp)).toEqual([0.8, 1.25]);
});

test("zoom stays within bounds and keeps the pointer anchor", () => {
  expect(zoomRange([0, 1], 0.25, 0.5)).toEqual([0.125, 0.625]);
  expect(zoomRange([0.125, 0.625], 0.25, 2)).toEqual([0, 1]);
  expect(fitRange(-0.2, 0.25)).toEqual([0, 0.25]);
  expect(fitRange(0.9, 0.25)).toEqual([0.75, 1]);
  expect(linearTicks([0, 0.00003], 3)).toEqual([0, 0.00001, 0.00002, 0.00003]);
});
