// Ported from the old dashboard. Fees use calendar-day proration; unknown
// fees stay unknown (null), never zero.
import type { Dataset, Filters, Payer } from "./aggregate";
import { fmtDate, localDate } from "./format";
import type { SubscriptionPeriod } from "./types";

export const PAYER_LABELS: Record<Payer, string> = {
  self: "Self-paid",
  work: "Work-paid",
  all: "All fees",
};

export function feeHarnesses(ds: Dataset, f: Filters): string[] {
  const subs = ds.summary.subscriptions ?? {};
  return Object.keys(subs).filter((name) => subs[name].length && (!f.harness || name === f.harness));
}

/** The fee for one harness in the month of `month`, within an optional day range. */
export function monthlyFee(
  periods: SubscriptionPeriod[],
  payer: Payer,
  month: string,
  rangeStart: string | null = null,
  rangeEnd: string | null = null,
): number | null {
  const monthStart = month.slice(0, 7) + "-01";
  const date = localDate(monthStart);
  const endDate = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const monthEnd = fmtDate(endDate);
  const days = endDate.getDate();
  const start = rangeStart && rangeStart > monthStart ? rangeStart : monthStart;
  const end = rangeEnd && rangeEnd < monthEnd ? rangeEnd : monthEnd;
  let total = 0;
  let unknown = false;
  if (start > end) return 0;
  for (const p of periods) {
    if (p.outside_dataset || (payer !== "all" && p.payer !== payer)) continue;
    if ((p.end && p.end < start) || (p.start && p.start > end)) continue;
    if (!p.start) {
      unknown = true;
      continue;
    }
    const from = p.start > start ? p.start : start;
    const to = p.end && p.end < end ? p.end : end;
    if (from > to) continue;
    if (p.monthly_usd === null) {
      unknown = true;
      continue;
    }
    const activeDays = Math.round((+localDate(to) - +localDate(from)) / 86400000) + 1;
    total += (p.monthly_usd * activeDays) / days;
  }
  return unknown ? null : total;
}

export function totalMonthlyFee(ds: Dataset, f: Filters, month: string): number | null {
  const subs = ds.summary.subscriptions ?? {};
  const values = feeHarnesses(ds, f).map((name) => monthlyFee(subs[name], f.payer, month));
  return values.some((v) => v === null) ? null : values.reduce<number>((a, v) => a + (v ?? 0), 0);
}

/** Running fee total at the end of each bucket, through the last plotted date. */
export function cumulativeFees(ds: Dataset, f: Filters, buckets: string[], start: string, end: string): (number | null)[] {
  const subs = ds.summary.subscriptions ?? {};
  const names = feeHarnesses(ds, f);
  let cursor = start;
  let total = 0;
  let unknown = false;
  return buckets.map((bucket) => {
    const boundary = localDate(bucket);
    if (f.grain === "month") boundary.setMonth(boundary.getMonth() + 1);
    else boundary.setDate(boundary.getDate() + (f.grain === "week" ? 7 : 1));
    boundary.setDate(boundary.getDate() - 1);
    const cutoff = fmtDate(boundary) < end ? fmtDate(boundary) : end;
    if (cursor <= cutoff) {
      const month = localDate(cursor.slice(0, 7) + "-01");
      while (fmtDate(month) <= cutoff) {
        for (const name of names) {
          const fee = monthlyFee(subs[name], f.payer, fmtDate(month), cursor, cutoff);
          if (fee === null) unknown = true;
          else total += fee;
        }
        month.setMonth(month.getMonth() + 1);
      }
      const next = localDate(cutoff);
      next.setDate(next.getDate() + 1);
      cursor = fmtDate(next);
    }
    return unknown ? null : total;
  });
}
