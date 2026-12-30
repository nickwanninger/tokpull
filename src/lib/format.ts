// Ported from dashboard.html. Small costs stay visible.
const usd = (digits: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  });
const usd2 = usd(2);
const usd6 = usd(6);
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function money(n: number | null | undefined): string {
  n = n || 0;
  if (n !== 0 && Math.abs(n) < 0.000001) return n < 0 ? ">−$0.000001" : "<$0.000001";
  return (Math.abs(n) < 0.01 ? usd6 : usd2).format(n);
}

export const count = (n: number | null | undefined) => whole.format(n || 0);
export const compact = (n: number | null | undefined) => short.format(n || 0);
export const tickMoney = (n: number) =>
  Math.abs(n) < 1 ? money(n) : (n < 0 ? "−" : "") + "$" + compact(Math.abs(n));
export const percent = (n: number, digits = 1) => (Number.isFinite(n) ? n.toFixed(digits) : "0.0") + "%";

// Point dates are calendar days in the summary time zone. Parse and format
// them as plain dates; never convert them between zones.
export const localDate = (d: string) => new Date(d + "T00:00:00");
export const fmtDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const monthLabel = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit" });
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function bucketLabel(d: string, grain: "day" | "week" | "month"): string {
  return (grain === "month" ? monthLabel : dayLabel).format(localDate(d));
}
