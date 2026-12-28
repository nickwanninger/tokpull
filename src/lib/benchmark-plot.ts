import { frontier, type Placement } from "./benchmarks";
import { labColor } from "./colors";
import type { BenchmarkModel } from "./types";

export type PlotMetric = "score" | "score-per-cost" | "cost";
export type PlotMode = "cost" | "date";
export type Range = [number, number];
export type PlotWindow = { x: Range; y: Range };
export type Position = { x: number; y: number };

export interface PlotPoint extends Position {
  model: BenchmarkModel;
  spend: number;
  parts: Placement[];
  radius: number;
}

export interface PlotFamily {
  id: string;
  color: string;
  used: boolean;
  points: PlotPoint[];
  line: PlotPoint[];
}

export const FULL_WINDOW: PlotWindow = { x: [0, 1], y: [0, 1] };
export const DAY = 86_400_000;
const EFFORTS = ["default", "none", "minimal", "low", "medium", "high", "xhigh", "max"];
const effort = (model: BenchmarkModel) => EFFORTS.indexOf(model.effort);

export function unreleasedModelIds(models: BenchmarkModel[], endDate: string): ReadonlySet<string> {
  const cutoff = Date.parse(endDate);
  if (!Number.isFinite(cutoff)) return new Set();
  return new Set(models.filter((model) => model.release_date && Date.parse(model.release_date) > cutoff).map((model) => model.id));
}

export function plotValues(model: BenchmarkModel, index: string, mode: PlotMode, metric: PlotMetric, log: boolean): Position | null {
  const score = model.scores[index];
  const cost = model.cost_per_task;
  const hasCost = cost !== null && Number.isFinite(cost) && cost >= 0;
  if (mode === "cost") {
    return hasCost && (!log || cost > 0) && Number.isFinite(score) ? { x: cost, y: score } : null;
  }
  const date = model.release_date ? Date.parse(model.release_date) : NaN;
  if (!Number.isFinite(date)) return null;
  if (metric === "cost") return hasCost ? { x: date, y: cost } : null;
  if (!Number.isFinite(score)) return null;
  if (metric === "score") return { x: date, y: score };
  return hasCost && cost > 0 && Number.isFinite(score / cost) ? { x: date, y: score / cost } : null;
}

export function chartModels(models: BenchmarkModel[], index: string, mode: PlotMode, metric: PlotMetric, log = false) {
  const available = models.filter((model) => plotValues(model, index, mode, metric, log));
  if (mode === "cost") return available;
  const highest = new Map<string, Map<string, number>>();
  for (const model of available) {
    const family = highest.get(model.family) ?? new Map<string, number>();
    highest.set(model.family, family);
    const day = model.release_date!;
    family.set(day, Math.max(effort(model), family.get(day) ?? -1));
  }
  return available.filter((model) => effort(model) === highest.get(model.family)?.get(model.release_date!));
}

export function plotFrontier(points: PlotPoint[], index: string, mode: PlotMode) {
  if (mode === "cost") {
    const byModel = new Map(points.map((point) => [point.model, point]));
    return frontier(points.map((point) => point.model), index).map((model) => byModel.get(model)!);
  }
  let best = -Infinity;
  let recordDate = -Infinity;
  return points.toSorted((a, b) => a.x - b.x || b.y - a.y || a.model.name.localeCompare(b.model.name)).filter((point) => {
    if (point.y < best || (point.y === best && point.x !== recordDate)) return false;
    best = point.y;
    recordDate = point.x;
    return true;
  });
}

export function makePlot(models: BenchmarkModel[], placements: Placement[], usage: ReadonlySet<string>, index: string, mode: PlotMode, metric: PlotMetric, log: boolean) {
  const byVariant = new Map<string, { spend: number; parts: Placement[] }>();
  let maxSpend = 0;
  let total = 0;
  for (const part of placements) {
    total += part.spend;
    if (part.reason !== "placed" || part.spend <= 0 || !part.variant) continue;
    const entry = byVariant.get(part.variant.id) ?? { spend: 0, parts: [] };
    entry.spend += part.spend;
    entry.parts.push(part);
    byVariant.set(part.variant.id, entry);
    maxSpend = Math.max(maxSpend, entry.spend);
  }
  const byFamily = new Map<string, PlotFamily>();
  const points: PlotPoint[] = [];
  let plottedSpend = 0;
  for (const model of models) {
    const values = plotValues(model, index, mode, metric, log);
    if (!values) continue;
    const { spend, parts } = byVariant.get(model.id) ?? { spend: 0, parts: [] };
    const radius = spend > 0 ? Math.max(4.3, 22 * Math.sqrt(spend / maxSpend)) : 4.3;
    const point = { ...values, model, spend, parts, radius };
    const id = model.family;
    const family = byFamily.get(id) ?? { id, color: labColor(model.creator), used: usage.has(id), points: [], line: [] };
    family.points.push(point);
    byFamily.set(id, family);
    points.push(point);
    plottedSpend += spend;
  }
  const families = [...byFamily.values()].sort((a, b) => Number(a.used) - Number(b.used));
  if (mode === "cost") {
    for (const family of families) {
      family.line = family.points.filter((p) => effort(p.model) >= 2).sort((a, b) => effort(a.model) - effort(b.model) || a.x - b.x);
    }
  }
  return { families, points, usedFamilies: usage, total, unplotted: Math.max(0, total - plottedSpend) };
}

export function niceStep(span: number, count: number) {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const factor = [1, 2, 2.5, 5, 10].find((value) => value >= raw / power) ?? 10;
  return factor * power;
}

export function linearTicks([low, high]: Range, count: number) {
  const step = niceStep(high - low, count);
  const first = Math.ceil(low / step - 1e-8);
  const last = Math.floor(high / step + 1e-8);
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}

/** Log ranges use natural log units. */
export function plotDomains(points: PlotPoint[], mode: PlotMode, log: boolean): PlotWindow {
  let xLow = Infinity;
  let xHigh = 0;
  let yHigh = 0;
  for (const point of points) {
    xLow = Math.min(xLow, point.x);
    xHigh = Math.max(xHigh, point.x);
    yHigh = Math.max(yHigh, point.y);
  }
  let x: Range = [0, xHigh * 1.1 || 1];
  if (mode === "date" && points.length) {
    const padding = Math.max(15 * DAY, (xHigh - xLow) * 0.04);
    x = [xLow - padding, xHigh + padding];
  } else if (log && points.length) {
    x = [Math.log(xLow) + Math.log(0.8), Math.log(xHigh) + Math.log(1.25)];
  }
  const step = niceStep((yHigh || 1) * 1.12, 5);
  return { x, y: [0, Math.ceil((yHigh * 1.06 || 1) / step) * step] };
}

export const intoRange = ([low, high]: Range, unit: number) => low + unit * (high - low);
export const fromRange = ([low, high]: Range, value: number) => (value - low) / (high - low);

export function fitRange(low: number, span: number): Range {
  const size = Math.min(1, Math.max(0.001, span));
  const start = Math.max(0, Math.min(1 - size, low));
  return [start, start + size];
}

export function zoomRange(range: Range, anchor: number, factor: number): Range {
  const span = Math.min(1, Math.max(0.001, (range[1] - range[0]) * factor));
  return fitRange(intoRange(range, anchor) - anchor * span, span);
}

export function segmentDistance(p: Position, a: Position, b: Position) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const unit = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return (p.x - a.x - unit * dx) ** 2 + (p.y - a.y - unit * dy) ** 2;
}
