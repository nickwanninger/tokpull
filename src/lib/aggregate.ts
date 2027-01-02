import { harnessColor, OTHER, rankColor, SLOTS } from "./colors";
import { fmtDate, localDate } from "./format";
import { providerForModel, providerVariantColor, type ProviderId } from "./providers";
import type { UsageDb } from "./usage-db";
import {
  TOKEN_FIELDS,
  type CacheUsage,
  type Costed,
  type SummaryMetadata,
  type TimelinePoint,
  type TokenField,
} from "./types";

export type CostMode = "combined" | "recorded" | "estimated";
export type Grain = "day" | "week" | "month";
export type Breakdown = "model" | "harness" | "host";
export type Payer = "self" | "work" | "all";
export const VIEWS = ["overview", "projects", "sessions", "hosts", "models", "prices", "what-if", "benchmarks", "activity", "tools", "limits", "data", "sync", "settings"] as const;
export type View = (typeof VIEWS)[number];

export interface Filters {
  view: View;
  from: string;
  to: string;
  host: string;
  harness: string;
  model: string;
  cost: CostMode;
  undated: boolean;
  grain: Grain;
  breakdown: Breakdown;
  payer: Payer;
  /** Artificial Analysis index id for the Benchmarks view. */
  index: string;
}

export const COST_LABELS: Record<CostMode, string> = {
  combined: "Recorded + estimates",
  recorded: "Recorded only",
  estimated: "Estimates only",
};

/** Facts that do not depend on the filters. */
export interface Dataset {
  summary: SummaryMetadata;
  usageDb: UsageDb;
  sessionCount: number;
  hasActivity: boolean;
  first: string;
  last: string;
  harnesses: string[];
  hosts: string[];
  models: string[];
  /** Models with nonzero spend, by all-time spend. The rank sets the color. */
  rankedModels: string[];
  modelColor: (model: string) => string;
  hostColor: (host: string) => string;
  harnessColor: (harness: string) => string;
}

export function makeDataset(usageDb: UsageDb): Dataset {
  const catalog = usageDb.catalog();
  const providerCounts = new Map<ProviderId, number>();
  const modelColors = new Map<string, string>();
  let fallbackRank = 0;
  for (const model of catalog.rankedModels) {
    const provider = providerForModel(model);
    if (provider) {
      const index = providerCounts.get(provider.id) ?? 0;
      providerCounts.set(provider.id, index + 1);
      modelColors.set(model, providerVariantColor(provider, index));
    } else {
      modelColors.set(model, rankColor(fallbackRank++));
    }
  }
  const hostSlot = new Map(catalog.hosts.map((h, i) => [h, i < SLOTS.length ? SLOTS[i] : OTHER]));
  return {
    ...catalog,
    summary: usageDb.metadata(),
    usageDb,
    modelColor: (m) => modelColors.get(m) ?? providerForModel(m)?.color ?? OTHER,
    hostColor: (h) => hostSlot.get(h) ?? OTHER,
    harnessColor,
  };
}

export const spendOf =
  (mode: CostMode) =>
  (p: Costed): number =>
    mode === "recorded"
      ? p.recorded_cost_usd
      : mode === "estimated"
        ? p.priced_estimate_usd
        : p.recorded_cost_usd + p.priced_estimate_usd;

export const sum = <T,>(rows: readonly T[], get: (r: T) => number) => rows.reduce((a, r) => a + get(r), 0);

export const sessionCount = (rows: TimelinePoint[]) =>
  new Set(rows.flatMap((p) => p.session_ids.map((id) => p.harness + ":" + id))).size;

export const tokenSum = (rows: { tokens: Record<TokenField, number> }[]) =>
  Object.fromEntries(TOKEN_FIELDS.map((f) => [f, sum(rows, (p) => p.tokens[f])])) as Record<TokenField, number>;

export function cacheHitRates(buckets: Bucket<CacheUsage>[]) {
  let totalRead = 0;
  let totalPrompt = 0;
  const periods = buckets.map(({ date, rows }) => {
    const counts = new Map<string, { read: number; prompt: number }>();
    for (const { model, tokens } of rows) {
      const prompt = tokens.input + tokens.cache_read + tokens.cache_write;
      totalRead += tokens.cache_read;
      totalPrompt += prompt;
      const count = counts.get(model) ?? { read: 0, prompt: 0 };
      count.read += tokens.cache_read;
      count.prompt += prompt;
      counts.set(model, count);
    }

    const rates = new Map<string, number>();
    for (const [model, { read, prompt }] of counts) {
      if (prompt > 0) {
        rates.set(model, (read / prompt) * 100);
      }
    }
    return { date, rates };
  });

  return { periods, overall: totalPrompt > 0 ? (totalRead / totalPrompt) * 100 : null };
}

export function bucketOf(d: string, grain: Grain): string {
  if (grain === "month") return d.slice(0, 7) + "-01";
  if (grain === "week") {
    const t = localDate(d);
    t.setDate(t.getDate() - ((t.getDay() + 6) % 7));
    return fmtDate(t);
  }
  return d;
}

export interface Bucket<T = TimelinePoint> {
  date: string;
  rows: T[];
}

/** The effective range: filter dates clamped to the data. */
type DateBounds = Pick<Dataset, "first" | "last">;
export const rangeOf = (f: Filters, ds: DateBounds) => ({
  start: f.from && f.from > ds.first ? f.from : ds.first,
  end: f.to && f.to < ds.last ? f.to : ds.last,
});

export function cacheHitBuckets(rows: CacheUsage[], filters: Filters, bounds: DateBounds, readHourly?: () => CacheUsage[]) {
  const { start, end } = rangeOf(filters, bounds);
  const hourMs = 3_600_000;
  const dayMs = 24 * hourMs;
  const pointLimit = 35;
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  const days = (endMs - startMs) / dayMs + 1;
  const buckets: (Bucket<CacheUsage> & { end: string })[] = [];
  if (!Number.isFinite(days) || days <= 0) {
    return { buckets, hoursPerPoint: 24 };
  }

  const hourlyWidth = Math.ceil((days * 24) / pointLimit);
  const hourlyRows = hourlyWidth < 24 ? readHourly?.() ?? [] : [];
  const hourly = hourlyRows.length > 0;
  const hoursPerPoint = hourly ? hourlyWidth : Math.ceil(days / pointLimit) * 24;
  const widthMs = hoursPerPoint * hourMs;
  const endExclusive = endMs + dayMs;
  const label = (ms: number) => new Date(ms).toISOString().slice(0, hourly ? 24 : 10);
  for (let first = startMs; first < endExclusive; first += widthMs) {
    const last = Math.min(first + widthMs, endExclusive) - (hourly ? 0 : dayMs);
    buckets.push({ date: label(first), end: label(last), rows: [] });
  }

  for (const row of hourly ? hourlyRows : rows) {
    if (row.date && row.date >= start && row.date <= end) {
      const time = Date.parse(row.date) + (hourly ? (row.hour ?? 0) * hourMs : 0);
      const index = Math.floor((time - startMs) / widthMs);
      buckets[index].rows.push(row);
    }
  }

  return { buckets, hoursPerPoint };
}

/** Dated rows per bucket. Empty buckets inside the range stay as zero. */
export function groups<T extends { date: string | null }>(rows: T[], f: Filters, ds: DateBounds, grain = f.grain): Bucket<T>[] {
  const map = new Map<string, T[]>();
  for (const p of rows) {
    if (!p.date) continue;
    const k = bucketOf(p.date, grain);
    (map.get(k) ?? map.set(k, []).get(k)!).push(p);
  }
  if (!map.size) return [];
  const { start, end } = rangeOf(f, ds);
  for (const cursor = localDate(bucketOf(start, grain)); fmtDate(cursor) <= bucketOf(end, grain); ) {
    const date = fmtDate(cursor);
    if (!map.has(date)) map.set(date, []);
    if (grain === "month") cursor.setMonth(cursor.getMonth() + 1);
    else cursor.setDate(cursor.getDate() + (grain === "week" ? 7 : 1));
  }
  return [...map].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({ date, rows }));
}

export interface ModelRow {
  model: string;
  harnesses: string[];
  rows: TimelinePoint[];
  recorded: number;
  estimated: number;
  spend: number;
  tokens: number;
  /** Cache read tokens as a percentage of all input tokens. */
  cache: number;
  sessions: number;
  issues: number;
  unpriced: number;
}

export function buildModels(rows: TimelinePoint[], mode: CostMode): ModelRow[] {
  const by = new Map<string, TimelinePoint[]>();
  for (const p of rows) (by.get(p.model) ?? by.set(p.model, []).get(p.model)!).push(p);
  const spend = spendOf(mode);
  return [...by].map(([model, ps]) => {
    const ts = tokenSum(ps);
    const input = ts.input + ts.cache_read + ts.cache_write;
    return {
      model,
      harnesses: [...new Set(ps.map((p) => p.harness))].sort(),
      rows: ps,
      recorded: sum(ps, (p) => p.recorded_cost_usd),
      estimated: sum(ps, (p) => p.priced_estimate_usd),
      spend: sum(ps, spend),
      tokens: sum(ps, (p) => p.tokens.total),
      cache: input ? (ts.cache_read / input) * 100 : 0,
      sessions: sessionCount(ps),
      issues: sum(ps, (p) => p.verification_observations),
      unpriced: sum(ps, (p) => p.unpriced_observations),
    };
  });
}

/** The preceding range of equal length, with the same host, harness, and model filters. */
export function previousRange(f: Filters, ds: Dataset) {
  const from = f.from || ds.first;
  const to = f.to || ds.last;
  if (!from || !to || from > to) return null;
  const days = Math.round((+localDate(to) - +localDate(from)) / 86400000) + 1;
  const end = localDate(from);
  const start = localDate(from);
  end.setDate(end.getDate() - 1);
  start.setDate(start.getDate() - days);
  const range = { ...f, from: fmtDate(start), to: fmtDate(end), undated: false };
  return { days, rows: ds.usageDb.usage(range) };
}

export function tokenMix(rows: TimelinePoint[], mode: CostMode) {
  const spend = spendOf(mode);
  const totals = tokenSum(rows);
  const total = sum(TOKEN_FIELDS, (f) => totals[f]);
  const costs = Object.fromEntries(
    [...TOKEN_FIELDS, "unallocated" as const].map((field) => [
      field,
      sum(rows, (p) => {
        const d = p.token_cost_usd;
        if (!d) return field === "unallocated" ? spend(p) : 0;
        return (mode === "estimated" ? 0 : d.recorded[field] || 0) + (mode === "recorded" ? 0 : d.estimated[field] || 0);
      }),
    ]),
  ) as Record<TokenField | "unallocated", number>;
  const inferred = mode !== "estimated" && rows.some((p) => p.inferred_token_cost_usd > 0);
  const partial =
    Math.abs(costs.unallocated) > 1e-9 || (mode !== "recorded" && rows.some((p) => p.unpriced_observations > 0));
  return { totals, total, costs, inferred, partial };
}

/** Top keys with fixed colors, plus "Other" when needed. */
export function seriesFor<T>(
  rows: T[],
  key: (r: T) => string,
  ranked: string[],
  color: (k: string) => string,
  limit = 8,
) {
  const present = new Set(rows.map(key));
  const top = ranked.filter((k) => present.has(k)).slice(0, limit);
  const series = top.map((name, i) => ({ key: `s${i}`, label: name, color: color(name), match: (r: T) => key(r) === name }));
  if ([...present].some((k) => !top.includes(k)))
    series.push({ key: "other", label: "Other", color: OTHER, match: (r: T) => !top.includes(key(r)) });
  return series;
}
