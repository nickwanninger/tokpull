// Ported from the old dashboard. Codex reports one used % per limit window.
// The 5-hour and weekly windows sometimes report 299 and 10079 minutes, so
// samples are classified by length.
import type { LimitRow } from "./types";

export type LimitKind = "5h" | "weekly";

export interface LimitSample {
  t: number;
  reset: number | null;
  used: number;
  minutes: number;
  kind: LimitKind;
}

export function limitSamples(rows: LimitRow[] | undefined): LimitSample[] {
  return (rows ?? [])
    .filter((r) => r.harness === "codex" && r.limit_id === "codex")
    .map((r) => ({
      t: Date.parse(r.observed_at),
      reset: r.resets_at ? Date.parse(r.resets_at) : null,
      used: r.used_percent,
      minutes: r.window_minutes,
      kind: (r.window_minutes < 1440 ? "5h" : "weekly") as LimitKind,
    }))
    .filter((r) => Number.isFinite(r.t) && Number.isFinite(r.used))
    .sort((a, b) => a.t - b.t);
}

/**
 * Step segments [start, end, used]. Use holds until the next sample or the
 * window reset, then drops to 0. Old logs have no reset time; then the value
 * holds for one window length.
 */
export function limitSegments(rows: LimitSample[], start: number, end: number): [number, number, number][] {
  const segments: [number, number, number][] = [];
  const add = (a: number, b: number, v: number) => {
    a = Math.max(a, start);
    b = Math.min(b, end);
    if (b > a) segments.push([a, b, v]);
  };
  rows.forEach((r, i) => {
    const next = i + 1 < rows.length ? rows[i + 1].t : end;
    const reset = r.reset ?? r.t + r.minutes * 60000;
    const stop = reset < next ? reset : next;
    add(r.t, stop, r.used);
    if (stop < next) add(stop, next, 0);
  });
  return segments;
}

export interface LimitWindow {
  reset: number;
  lastReset: number;
  peak: number;
  firstSeen: number;
  samples: number;
  /** The time the next window started, when that was over an hour before this reset. */
  endedEarly: number | null;
}

/** Reset times jitter by seconds. Samples with resets within two minutes share a window. */
export function limitWindows(samples: LimitSample[], kind: LimitKind): LimitWindow[] {
  const windows: LimitWindow[] = [];
  samples
    .filter((r) => r.kind === kind && r.reset !== null)
    .sort((a, b) => a.reset! - b.reset!)
    .forEach((r) => {
      const w = windows.at(-1);
      if (w && r.reset! - w.lastReset <= 120000) {
        w.lastReset = r.reset!;
        w.peak = Math.max(w.peak, r.used);
        w.firstSeen = Math.min(w.firstSeen, r.t);
        w.samples++;
      } else windows.push({ reset: r.reset!, lastReset: r.reset!, peak: r.used, firstSeen: r.t, samples: 1, endedEarly: null });
    });
  windows.forEach((w, i) => {
    const next = windows[i + 1];
    w.endedEarly = next && next.firstSeen < w.reset - 3600000 ? next.firstSeen : null;
  });
  return windows;
}

export const WEEK_MS = 7 * 86400000;
const HOUR_MS = 3600000;

/** Spend in one local hour that starts at `t`. */
export interface HourSpend {
  t: number;
  spend: number;
}

export interface WindowValue {
  reset: number;
  start: number;
  /** The reset, the start of the next window, or now: the first of the three. */
  end: number;
  peak: number;
  spend: number;
  /** Spend scaled to 100% use. */
  full: number;
}

/**
 * Spend inside each weekly window with use. A window starts one week before
 * its reset. It stops at the start of the next window with use, because Codex
 * sometimes resets the allowance early. Windows at 0% do not stop a window:
 * Codex reports them before the first request of a week. Spend in a partial
 * hour counts in proportion to the minutes inside the window.
 */
export function windowValues(windows: LimitWindow[], hours: HourSpend[], now: number): WindowValue[] {
  const used = windows.filter((w) => w.peak > 0);
  return used.map((w, i) => {
    const start = w.reset - WEEK_MS;
    const next = used[i + 1];
    const end = Math.min(w.reset, next ? next.reset - WEEK_MS : Infinity, now);
    let spend = 0;
    for (const h of hours) {
      const overlap = Math.min(h.t + HOUR_MS, end) - Math.max(h.t, start);
      if (overlap > 0) spend += (h.spend * overlap) / HOUR_MS;
    }
    return { reset: w.reset, start, end, peak: w.peak, spend, full: (spend / w.peak) * 100 };
  });
}

/** Total spend over total use, scaled to one full window. Large windows weigh more than small ones. */
export function fullWindowValue(values: WindowValue[]): number | null {
  const peak = values.reduce((a, v) => a + v.peak, 0);
  return peak > 0 ? (values.reduce((a, v) => a + v.spend, 0) / peak) * 100 : null;
}
