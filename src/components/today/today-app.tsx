/**
 * The menu bar popover: today and the last 7 days. It reads a small summary
 * from the shell (`today_summary`), not usage.db, so it opens fast.
 */
import { Loader2, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HarnessIcon } from "@/components/provider-icon";
import { TokenMix, hitLabel } from "@/components/sessions/token-mix";
import { Button } from "@/components/ui/button";
import { harnessColor } from "@/lib/colors";
import { compact, count, localDate, money } from "@/lib/format";
import { native, type Status, type TodaySummary, type TodayTotals } from "@/lib/native";
import { useTheme } from "@/lib/theme";
import { hitRate } from "@/lib/transcript/parse";
import { cn } from "@/lib/utils";

const tokens = (t: TodayTotals) => ({ input: t.input_tokens, output: t.output_tokens, cache_read: t.cache_read_tokens, cache_write: t.cache_write_tokens });
const total = (t: TodayTotals) => t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_write_tokens;

function time(stamp: string) {
  const d = new Date(stamp);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString("en-US", sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function statusText(s: Status | undefined, summary: TodaySummary | null | undefined) {
  if (s?.running) return "Syncing…";
  if (s?.last_report?.exit_code === 2) return "Last sync failed";
  if (summary) return `Data as of ${time(summary.generated_at)}`;
  return "No data yet";
}

function Totals({ label, totals, children }: { label: string; totals: TodayTotals; children?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-[11px] text-muted-foreground">
        <span className="font-medium tracking-wider uppercase">{label}</span>
        <span>
          {count(totals.sessions)} {totals.sessions === 1 ? "session" : "sessions"}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="tabular font-mono text-2xl font-semibold tracking-tight">{money(totals.spend_usd)}</span>
        <span className="tabular font-mono text-[11px] text-muted-foreground">
          {compact(total(totals))} tok · {hitLabel(hitRate(tokens(totals)))} hit
        </span>
      </div>
      <TokenMix tokens={tokens(totals)} />
      {children}
    </section>
  );
}

function Days({ days }: { days: TodaySummary["days"] }) {
  const max = Math.max(...days.map((d) => d.totals.spend_usd), 0);
  return (
    <div className="mt-1 grid grid-cols-7 gap-1.5">
      {days.map((d, i) => {
        const today = i === days.length - 1;
        const date = localDate(d.date);
        const label = date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
        return (
          <div key={d.date} className="flex flex-col items-center gap-1" title={`${label}: ${money(d.totals.spend_usd)}`}>
            <div className="flex h-12 w-full items-end">
              <div
                className={cn("w-full rounded-sm", today ? "bg-foreground" : "bg-muted-foreground/35")}
                style={{ height: max > 0 && d.totals.spend_usd > 0 ? `max(2px, ${(d.totals.spend_usd / max) * 100}%)` : "1px" }}
              />
            </div>
            <span className={cn("text-[10px]", today ? "font-semibold text-foreground" : "text-muted-foreground")}>{date.toLocaleDateString("en-US", { weekday: "narrow" })}</span>
          </div>
        );
      })}
    </div>
  );
}

function Harnesses({ rows }: { rows: TodaySummary["harnesses"] }) {
  if (!rows.length) return null;
  return (
    <table className="w-full text-xs">
      <thead className="text-[10px] tracking-wider text-muted-foreground uppercase">
        <tr>
          <th className="pb-1 text-left font-medium">Harness</th>
          <th className="pb-1 text-right font-medium">Today</th>
          <th className="pb-1 text-right font-medium">7 days</th>
        </tr>
      </thead>
      <tbody className="tabular font-mono">
        {rows.map((h) => (
          <tr key={h.harness}>
            <td className="py-0.5 font-sans">
              <span className="flex items-center gap-1.5">
                <HarnessIcon harness={h.harness} color={harnessColor(h.harness)} className="size-3.5" />
                {h.harness}
              </span>
            </td>
            <td className={cn("py-0.5 text-right", !h.today_usd && "text-muted-foreground")}>{money(h.today_usd)}</td>
            <td className="py-0.5 text-right">{money(h.week_usd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TodayApp() {
  useTheme();
  const [summary, setSummary] = useState<TodaySummary | null>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState<Status>();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The window is transparent; the card below draws the background.
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    const load = () =>
      native.todaySummary().then(
        (s) => {
          setSummary(s);
          setError("");
        },
        (e) => setError(String(e)),
      );
    load();
    native.syncStatus().then(setStatus, () => {});
    const offs = [native.onDatabase(load), native.onPopoverShown(load), native.onStatus(setStatus)];
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && native.hidePopover();
    window.addEventListener("keydown", onKey);
    return () => {
      offs.forEach((off) => off.then((f) => f()));
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // The window takes the height of the card.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new ResizeObserver(() => native.resizePopover(Math.ceil(el.getBoundingClientRect().height)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const todayLabel = summary ? localDate(summary.days[summary.days.length - 1].date).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" }) : "";

  return (
    <div ref={root} className="p-px">
      <div className="card-gradient flex flex-col gap-4 overflow-hidden rounded-xl border bg-popover p-4 text-popover-foreground">
        {summary ? (
          <>
            <Totals label={`Today · ${todayLabel}`} totals={summary.today} />
            <div className="h-px bg-border" />
            <Totals label="Last 7 days" totals={summary.week}>
              <Days days={summary.days} />
            </Totals>
            <Harnesses rows={summary.harnesses} />
          </>
        ) : summary === null ? (
          <p className="py-6 text-center text-xs text-muted-foreground">No usage data yet. Run a sync to build the database.</p>
        ) : error ? (
          <p className="py-6 text-center font-mono text-xs text-destructive">{error}</p>
        ) : (
          <div className="flex justify-center py-6">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        )}
        <div className="-mx-4 -mb-4 flex items-center gap-2 border-t bg-muted/40 px-4 py-2.5">
          <span className={cn("min-w-0 flex-1 truncate text-[11px]", status?.last_report?.exit_code === 2 ? "text-destructive" : "text-muted-foreground")}>
            {statusText(status, summary)}
          </span>
          <Button size="xs" variant="ghost" disabled={status?.running} onClick={() => native.syncNow()}>
            <RefreshCw className={cn(status?.running && "animate-spin")} /> Sync
          </Button>
          <Button size="xs" variant="outline" onClick={() => native.showDashboard()}>
            Dashboard
          </Button>
        </div>
      </div>
    </div>
  );
}
