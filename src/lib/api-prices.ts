import type { Tokens } from "./types";

export const PRICE_SERVICES = { standard: "Standard", priority: "Priority", flex: "Flex", batch: "Batch" } as const;
export type PriceService = keyof typeof PRICE_SERVICES;
export type Rates = [number | null, number | null, number | null, number | null];
export type RateScale = "linear" | "log";

interface RateBand {
  minimum_context: number;
  rates: Rates;
  cache_write_1h: number | null;
}

export interface PriceModel {
  id: string;
  release_date: string | null;
  overridden: boolean;
  services: Partial<Record<PriceService, RateBand[]>>;
}

export interface PriceCatalog {
  models: PriceModel[];
  usage_matches: Record<string, string>;
}

export interface Mix {
  output: number;
  read: number;
  write: number;
}

export function ratesFor(model: PriceModel, service: PriceService, context: number, hour: boolean): Rates {
  const band = model.services[service]?.findLast((band) => band.minimum_context <= context);
  if (!band) return [null, null, null, null];
  return hour ? [band.rates[0], band.rates[1], band.rates[2], band.cache_write_1h] : band.rates;
}

export function rateAxis(rows: readonly Rates[], scale: RateScale) {
  let min = Infinity;
  let max = 0;
  for (const rates of rows) {
    for (const rate of rates) {
      if (rate === null || rate === 0) continue;
      min = Math.min(min, rate);
      max = Math.max(max, rate);
    }
  }
  if (scale === "log") {
    const low = Number.isFinite(min) ? Math.log10(min) : 0;
    const high = max ? Math.log10(max) : 1;
    if (high === low) {
      return {
        ticks: [max / Math.sqrt(10), max, max * Math.sqrt(10)],
        position: (rate: number) => Math.log10(rate) - low + 0.5,
      };
    }
    const decades = Array.from({ length: Math.max(0, Math.ceil(high) - Math.floor(low) - 1) }, (_, index) =>
      10 ** (Math.floor(low) + index + 1));
    return {
      ticks: [Number.isFinite(min) ? min : 1, ...decades, max || 10],
      position: (rate: number) => (Math.log10(rate) - low) / (high - low),
    };
  }
  const high = max || 1;
  return {
    ticks: [0, high / 2, high],
    position: (rate: number) => rate / high,
  };
}

/** Shares are percentages. Cache shares use input tokens as their total. */
export function workloadRate(rates: Rates, mix: Mix): number | null {
  const input = (100 - mix.output) / 100;
  const weights = [input * (100 - mix.read - mix.write) / 100, mix.output / 100, input * mix.read / 100, input * mix.write / 100];
  let cost = 0;
  for (const [index, weight] of weights.entries()) {
    if (weight <= Number.EPSILON) continue;
    const rate = rates[index];
    if (rate === null) return null;
    cost += rate * weight;
  }
  return cost;
}

export function mixOf(tokens: Tokens[]): Mix | undefined {
  const output = tokens.reduce((sum, row) => sum + row.output, 0);
  const input = tokens.reduce((sum, row) => sum + row.input + row.cache_read + row.cache_write, 0);
  if (!input && !output) return;
  const read = input ? tokens.reduce((sum, row) => sum + row.cache_read, 0) / input * 100 : 0;
  const write = input ? tokens.reduce((sum, row) => sum + row.cache_write, 0) / input * 100 : 0;
  return { output: output / (input + output) * 100, read, write: Math.min(write, 100 - read) };
}

export function estimateReplacementCost(tokens: Tokens, rates: Rates): number | null {
  const [input, output, read, write] = rates;
  if (input === null || output === null) return null;
  return (tokens.input * input + tokens.output * output +
    tokens.cache_read * (read ?? input) + tokens.cache_write * (write ?? input)) / 1_000_000;
}
