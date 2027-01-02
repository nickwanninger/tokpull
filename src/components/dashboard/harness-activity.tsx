import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useMemo, useState } from "react";
import { HarnessIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useSize } from "@/hooks/use-size";
import { useViewState } from "@/hooks/use-view-state";
import { rangeOf, type Dataset, type Filters } from "@/lib/aggregate";
import { colorRamp, harnessColor, harnessLabel, quantizerFor, SEQ } from "@/lib/colors";
import { compact, count, fmtDate, localDate, money, percent } from "@/lib/format";
import type { Update } from "@/lib/state";
import type { UsageDb } from "@/lib/usage-db";
import { useFloatingTip } from "./floating-tip";
import { useSpendClock } from "./hourly-spend-strip";
import { Empty, Panel } from "./panel";

export type ActivityMetric = "tokens" | "spend" | "requests" | "sessions";

type HarnessDayRow = ReturnType<UsageDb["harnessCalendar"]>["days"][number];

export interface DayTotals {
  spend: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  prompt: number;
  tokens: number;
  requests: number;
  sessions: number;
}

export interface CalendarCell {
  date: string;
  col: number;
  row: number;
}

export interface HarnessSection {
  key: string;
  label: string;
  rank: number;
  days: Map<string, DayTotals>;
  spend: number;
  prompt: number;
  output: number;
  tokens: number;
  requests: number;
  sessions: number;
  metricTotal: number;
  share: number;
  activeDays: number;
  longestStreak: number;
  peak: { date: string; value: number };
}

const METRICS: { value: ActivityMetric; label: string; caption: string }[] = [
  { value: "tokens", label: "Tokens", caption: "total tokens" },
  { value: "spend", label: "Spend", caption: "spend" },
  { value: "requests", label: "Requests", caption: "requests" },
  { value: "sessions", label: "Sessions", caption: "sessions" },
];

const WEEKDAY_LABELS = ["Mon", "", "", "", "", "", "Sun"] as const;
const shortDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fullDay = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const monthShort = new Intl.DateTimeFormat("en-US", { month: "short" });
const monthYear = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" });

function emptyDay(): DayTotals {
  return { spend: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, prompt: 0, tokens: 0, requests: 0, sessions: 0 };
}

function addDay(target: DayTotals, row: HarnessDayRow) {
  target.spend += row.spend;
  target.input += row.input_tokens;
  target.output += row.output_tokens;
  target.cacheRead += row.cache_read_tokens;
  target.cacheWrite += row.cache_write_tokens;
  target.prompt += row.input_tokens + row.cache_read_tokens + row.cache_write_tokens;
  target.tokens += row.tokens;
  target.requests += row.requests;
  target.sessions += row.sessions;
}

export function metricValue(day: DayTotals | undefined, metric: ActivityMetric): number {
  if (!day) return 0;
  if (metric === "spend") return day.spend;
  if (metric === "requests") return day.requests;
  if (metric === "sessions") return day.sessions;
  return day.tokens;
}

export function formatMetric(value: number, metric: ActivityMetric): string {
  if (metric === "spend") return money(value);
  if (metric === "tokens") return compact(value);
  return count(value);
}

export const CELL_SIZE = 12;
export const CELL_GAP = 2;
export const CELL_STEP = CELL_SIZE + CELL_GAP;
export const LABEL_WIDTH = 26;
const MIN_WEEKS = 12;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const ZERO_HOURS = HOURS.map(() => 0);
const HOUR_TICKS = [0, 6, 12, 18, 24];
const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** Percentage along the 7-stop gradient bar for a daily value. */
export function gradientPosition(sortedNonzero: number[], value: number): number {
  if (value <= 0 || sortedNonzero.length === 0) return 3;
  if (sortedNonzero.length === 1) return 98;
  let below = 0;
  let equal = 0;
  for (const item of sortedNonzero) {
    if (item < value) below += 1;
    else if (item === value) equal += 1;
  }
  const rank = equal > 0 ? below + (equal - 1) / 2 : below;
  const fraction = Math.min(1, Math.max(0, rank / (sortedNonzero.length - 1)));
  return 16 + fraction * 82;
}

export function visibleWeekCount(width: number): number {
  if (width <= 0) return 52;
  return Math.max(MIN_WEEKS, Math.floor((width - LABEL_WIDTH - 4) / CELL_STEP));
}

export function shiftIsoDate(date: string, days: number): string {
  const next = localDate(date);
  next.setDate(next.getDate() + days);
  return fmtDate(next);
}

export function dateSequence(firstDay: string, lastDay: string): string[] {
  if (!firstDay || !lastDay || firstDay > lastDay) return [];
  const dates: string[] = [];
  for (const d = localDate(firstDay), last = localDate(lastDay); d <= last; d.setDate(d.getDate() + 1)) {
    dates.push(fmtDate(d));
  }
  return dates;
}

/** Fixed-width calendar grid of `weeks` Monday-start columns ending on `endDay`. */
export function buildWindowCells(endDay: string, weeks: number): CalendarCell[] {
  if (!endDay || weeks <= 0) return [];
  const last = localDate(endDay);
  const lastMonday = new Date(last);
  lastMonday.setDate(lastMonday.getDate() - ((lastMonday.getDay() + 6) % 7));
  const first = new Date(lastMonday);
  first.setDate(first.getDate() - (weeks - 1) * 7);
  const cells: CalendarCell[] = [];
  for (const d = new Date(first); d <= last; d.setDate(d.getDate() + 1)) {
    const index = Math.round((+d - +first) / 86400000);
    cells.push({ date: fmtDate(d), col: Math.floor(index / 7), row: index % 7 });
  }
  return cells;
}

export function buildCalendarCells(firstDay: string, lastDay: string): CalendarCell[] {
  if (!firstDay || !lastDay || firstDay > lastDay) return [];
  const first = localDate(firstDay);
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const cells: CalendarCell[] = [];
  for (const d = new Date(first), last = localDate(lastDay); d <= last; d.setDate(d.getDate() + 1)) {
    const date = fmtDate(d);
    const index = Math.round((+d - +first) / 86400000);
    if (date >= firstDay) cells.push({ date, col: Math.floor(index / 7), row: index % 7 });
  }
  return cells;
}

export function monthTicks(cells: CalendarCell[]) {
  if (!cells.length) return [];
  const multiYear = cells[0].date.slice(0, 4) !== cells[cells.length - 1].date.slice(0, 4);
  const raw = cells.filter((cell, index) => index === 0 || cell.date.endsWith("-01"));
  const visible = raw.filter((tick, index) => index > 0 || raw.length === 1 || raw[1].col - tick.col >= 3);
  return visible.map((tick, index) => {
    const date = localDate(tick.date);
    const month = monthShort.format(date);
    const showYear = multiYear && (index === 0 || tick.date.slice(5, 7) === "01");
    return {
      date: tick.date,
      col: tick.col,
      label: showYear ? `${month} '${tick.date.slice(2, 4)}` : month,
    };
  });
}

export function formatRangeBadge(start: string, end: string): string {
  if (!start || !end) return "";
  if (start === end) return fullDay.format(localDate(start));
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  if (sameYear) {
    return `${monthShort.format(localDate(start))} – ${monthShort.format(localDate(end))} ${start.slice(0, 4)}`;
  }
  return `${monthYear.format(localDate(start))} – ${monthYear.format(localDate(end))}`;
}

function summarizeSection(
  key: string,
  label: string,
  rank: number,
  days: Map<string, DayTotals>,
  rangeDates: string[],
  metric: ActivityMetric,
  sessions: number,
): HarnessSection {
  let spend = 0;
  let prompt = 0;
  let output = 0;
  let tokens = 0;
  let requests = 0;
  let activeDays = 0;
  let longestStreak = 0;
  let streak = 0;
  let peak = { date: "", value: 0 };

  for (const date of rangeDates) {
    const day = days.get(date);
    const value = metricValue(day, metric);
    if (day) {
      spend += day.spend;
      prompt += day.prompt;
      output += day.output;
      tokens += day.tokens;
      requests += day.requests;
    }
    if (value > 0) {
      activeDays += 1;
      streak += 1;
      if (streak > longestStreak) longestStreak = streak;
      if (value > peak.value) peak = { date, value };
    } else {
      streak = 0;
    }
  }

  const metricTotal =
    metric === "spend" ? spend : metric === "requests" ? requests : metric === "sessions" ? sessions : tokens;

  return {
    key,
    label,
    rank,
    days,
    spend,
    prompt,
    output,
    tokens,
    requests,
    sessions,
    metricTotal,
    share: 0,
    activeDays,
    longestStreak,
    peak,
  };
}

export const PINNED_HARNESS_ORDER = ["claude", "codex", "antigravity"] as const;
export const DEFAULT_COLLAPSED_HARNESSES: Record<string, boolean> = { hermes: true };

function harnessPriority(harness: string): number {
  const index = PINNED_HARNESS_ORDER.indexOf(harness as (typeof PINNED_HARNESS_ORDER)[number]);
  return index === -1 ? PINNED_HARNESS_ORDER.length : index;
}

export function buildHarnessSections(
  rows: HarnessDayRow[],
  sessionsByHarness: Record<string, number>,
  rangeDates: string[],
  metric: ActivityMetric,
) {
  const byHarness = new Map<string, Map<string, DayTotals>>();
  const allDays = new Map<string, DayTotals>();

  for (const row of rows) {
    let harnessDays = byHarness.get(row.harness);
    if (!harnessDays) byHarness.set(row.harness, (harnessDays = new Map()));
    let harnessDay = harnessDays.get(row.date);
    if (!harnessDay) harnessDays.set(row.date, (harnessDay = emptyDay()));
    addDay(harnessDay, row);

    let combinedDay = allDays.get(row.date);
    if (!combinedDay) allDays.set(row.date, (combinedDay = emptyDay()));
    addDay(combinedDay, row);
  }

  const harnesses = [...byHarness.entries()]
    .map(([harness, days]) =>
      summarizeSection(harness, harnessLabel(harness), 0, days, rangeDates, metric, sessionsByHarness[harness] ?? 0),
    )
    .filter((section) => section.tokens > 0 || section.spend !== 0 || section.requests > 0 || section.sessions > 0)
    .sort((a, b) =>
      harnessPriority(a.key) - harnessPriority(b.key) ||
      b.metricTotal - a.metricTotal ||
      b.tokens - a.tokens ||
      b.spend - a.spend ||
      a.key.localeCompare(b.key),
    );

  const totalSessions = harnesses.reduce((sum, section) => sum + section.sessions, 0);
  const all = summarizeSection("all", "All harnesses", 0, allDays, rangeDates, metric, totalSessions);
  const denominator = Math.abs(all.metricTotal);

  harnesses.forEach((section, index) => {
    section.rank = index + 1;
    section.share = denominator > 0 ? (Math.abs(section.metricTotal) / denominator) * 100 : 0;
  });

  return { all, harnesses };
}

function TopStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex items-baseline gap-1.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span title={title} className="tabular font-mono font-semibold text-foreground">
        {value}
      </span>
    </div>
  );
}

function primarySummary(section: HarnessSection, metric: ActivityMetric) {
  if (metric === "spend") {
    return {
      value: money(section.spend),
      title: undefined,
      detail: `${compact(section.tokens)} tok · ${count(section.sessions)} sess`,
      detailTitle: `${count(section.tokens)} tokens · ${count(section.sessions)} sessions`,
    };
  }
  if (metric === "requests") {
    return {
      value: count(section.requests),
      title: `${count(section.requests)} requests`,
      detail: `${count(section.sessions)} sess · ${money(section.spend)}`,
      detailTitle: `${count(section.sessions)} sessions · ${money(section.spend)}`,
    };
  }
  if (metric === "sessions") {
    return {
      value: count(section.sessions),
      title: `${count(section.sessions)} sessions`,
      detail: `${count(section.requests)} req · ${money(section.spend)}`,
      detailTitle: `${count(section.requests)} requests · ${money(section.spend)}`,
    };
  }
  return {
    value: compact(section.tokens),
    title: `${count(section.tokens)} tokens`,
    detail: `${compact(section.prompt)} in · ${compact(section.output)} out`,
    detailTitle: `Prompt (input + cache): ${count(section.prompt)} · Output: ${count(section.output)}`,
  };
}

function HarnessHourlyBreakdown({
  date,
  selectedDay,
  earliest,
  latest,
  clock,
  rows,
  hourlyByDate,
  onDayChange,
}: {
  date: string;
  selectedDay: string;
  earliest: string;
  latest: string;
  clock: ReturnType<typeof useSpendClock>;
  rows: { key: string; label: string; ramp: readonly string[]; isAll: boolean }[];
  hourlyByDate: Map<string, Map<string, number[]>>;
  onDayChange: (date: string) => void;
}) {
  const tip = useFloatingTip();
  const { today, hour, minute } = clock;
  const isToday = date === today;
  const currentHour = Number(hour);
  const nowPosition = ((currentHour * 60 + Number(minute)) / 1440) * 100;
  const dayHarnesses = hourlyByDate.get(date);

  const allHours = useMemo(() => {
    const totals = HOURS.map(() => 0);
    if (!dayHarnesses) return totals;
    for (const values of dayHarnesses.values()) {
      for (let h = 0; h < 24; h += 1) totals[h] += values[h];
    }
    return totals;
  }, [dayHarnesses]);

  const visibleLimit = isToday ? currentHour + 1 : 24;
  const allTotal = allHours.slice(0, visibleLimit).reduce((sum, value) => sum + value, 0);
  const hasAllRow = rows.some((row) => row.isAll);
  const dateLabel = isToday
    ? "Today"
    : localDate(date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  return (
    <div className="border-t border-border/70 pt-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2 text-xs">
          <span className="font-medium text-foreground">{dateLabel}</span>
          {!hasAllRow && (
            <span className="tabular font-mono text-muted-foreground" title="Daily spend split by hourly request count">
              {money(allTotal)}
            </span>
          )}
        </div>
        <div role="group" aria-label="Hourly spend day" className="flex shrink-0 items-center rounded-md border">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Previous day"
            title="Previous day"
            disabled={selectedDay <= earliest}
            onClick={() => onDayChange(shiftIsoDate(selectedDay, -1))}
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="rounded-none border-x"
            aria-label="Return to today"
            disabled={selectedDay === today}
            onClick={() => onDayChange(today)}
          >
            Today
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Next day"
            title="Next day"
            disabled={selectedDay >= latest}
            onClick={() => onDayChange(shiftIsoDate(selectedDay, 1))}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        {rows.map((row) => {
          const raw = row.isAll ? allHours : (dayHarnesses?.get(row.key) ?? ZERO_HOURS);
          const shown = isToday ? raw.slice(0, currentHour + 1) : raw;
          const color = quantizerFor(shown.map(Math.abs), row.ramp);
          const total = shown.reduce((sum, value) => sum + value, 0);
          return (
            <div key={row.key} className="flex items-center gap-2 sm:gap-4">
              <div className="flex w-36 shrink-0 items-center justify-between gap-2 text-[11px] sm:w-56">
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  {!row.isAll && <HarnessIcon harness={row.key} color={harnessColor(row.key)} className="size-3" />}
                  <span className={row.isAll ? "truncate font-medium text-foreground" : "truncate"}>{row.label}</span>
                </span>
                <span className="tabular shrink-0 font-mono text-foreground">
                  {row.isAll || total !== 0 ? money(total) : "—"}
                </span>
              </div>
              <div className="relative h-3 min-w-0 flex-1">
                <div
                  className="flex h-full divide-x divide-background/60 overflow-hidden rounded-[3px]"
                  role="list"
                  aria-label={`${row.label} hourly spend`}
                >
                  {HOURS.map((h) => {
                    const value = shown[h];
                    const time = `${hourLabel(h)}–${hourLabel(h + 1)}`;
                    const amount = value === undefined ? "Future hour" : money(value);
                    return (
                      <div
                        key={h}
                        role="listitem"
                        aria-label={`${time} · ${amount}`}
                        className="min-w-0 flex-1"
                        style={{ background: color(Math.abs(value ?? 0)) }}
                        onMouseMove={(event) =>
                          tip.show(event, {
                            title: `${time} · ${row.label}`,
                            rows: [{ label: "Spend", value: amount }],
                          })
                        }
                        onMouseLeave={tip.hide}
                      />
                    );
                  })}
                </div>
                {isToday && (
                  <div
                    role="img"
                    aria-label={`Current time ${hour}:${minute}`}
                    className="pointer-events-none absolute inset-y-0 w-0.5 bg-destructive"
                    style={{ left: `min(${nowPosition}%, calc(100% - 2px))` }}
                  />
                )}
              </div>
            </div>
          );
        })}
        <div className="flex items-center gap-2 pt-0.5 sm:gap-4" aria-hidden="true">
          <div className="w-36 shrink-0 sm:w-56" />
          <div className="tabular flex flex-1 justify-between font-mono text-[10px] text-muted-foreground">
            {HOUR_TICKS.map((tick) => (
              <span key={tick}>{hourLabel(tick)}</span>
            ))}
          </div>
        </div>
      </div>
      {tip.node}
    </div>
  );
}

function HeatmapBand({
  section,
  ramp,
  cells,
  months,
  weeks,
  ready,
  showMonths,
  collapsed,
  metric,
  filterFrom,
  filterTo,
  selectedDay,
  hoveredDay,
  filteredHarness,
  topHarness,
  onToggleCollapse,
  onSelectDay,
  onHoverDay,
  onSelectHarness,
}: {
  section: HarnessSection;
  ramp: readonly string[];
  cells: CalendarCell[];
  months: { date: string; col: number; label: string }[];
  weeks: number;
  ready: boolean;
  showMonths: boolean;
  collapsed: boolean;
  metric: ActivityMetric;
  filterFrom: string;
  filterTo: string;
  selectedDay: string;
  hoveredDay: string | null;
  filteredHarness: string;
  topHarness?: HarnessSection;
  onToggleCollapse: () => void;
  onSelectDay: (date: string) => void;
  onHoverDay: (date: string | null) => void;
  onSelectHarness?: (harness: string) => void;
}) {
  const tip = useFloatingTip();
  const isAll = section.key === "all";
  const inRange = (date: string) => (!filterFrom || date >= filterFrom) && (!filterTo || date <= filterTo);
  const sortedNonzero = useMemo(
    () =>
      [...section.days.values()]
        .map((day) => metricValue(day, metric))
        .filter((value) => value > 0)
        .sort((a, b) => a - b),
    [section.days, metric],
  );
  const color = useMemo(() => quantizerFor(sortedNonzero, ramp), [sortedNonzero, ramp]);

  const top = showMonths ? 14 : 3;
  const svgWidth = LABEL_WIDTH + weeks * CELL_STEP + 2;
  const svgHeight = top + 7 * CELL_STEP + 1;
  const primary = primarySummary(section, metric);
  const peakText = section.peak.date
    ? `${shortDay.format(localDate(section.peak.date))} · ${formatMetric(section.peak.value, metric)}`
    : "—";
  const highlightedCell = hoveredDay ? cells.find((c) => c.date === hoveredDay) : undefined;
  const selectedCell = selectedDay && selectedDay !== hoveredDay ? cells.find((c) => c.date === selectedDay) : undefined;
  const hoveredValue = hoveredDay ? metricValue(section.days.get(hoveredDay), metric) : 0;
  const markerPos = hoveredDay ? gradientPosition(sortedNonzero, hoveredValue) : 0;
  const hoverReadout = hoveredDay
    ? `${shortDay.format(localDate(hoveredDay))} · ${hoveredValue > 0 ? formatMetric(hoveredValue, metric) : "—"}`
    : "";

  if (collapsed) {
    return (
      <div className="border-t border-border/70 pt-2 first:border-t-0 first:pt-0">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={false}
          className="flex h-7 w-full cursor-pointer items-center gap-x-3 overflow-hidden rounded-md px-1 text-left transition-colors hover:bg-muted/60"
        >
          <span className="flex shrink-0 items-center gap-1.5">
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            {!isAll && <HarnessIcon harness={section.key} color={harnessColor(section.key)} className="size-3.5" />}
            <span className="text-[13px] font-semibold tracking-tight text-foreground">{section.label}</span>
          </span>
          {!isAll && (
            <span className="tabular shrink-0 font-mono text-[11px] text-muted-foreground">{percent(section.share, 1)}</span>
          )}
          <span title={primary.title} className="tabular shrink-0 font-mono text-xs font-medium text-foreground">
            {primary.value}
          </span>
          <span className="tabular min-w-0 truncate font-mono text-[11px] text-muted-foreground">
            Active {count(section.activeDays)}d · Streak {count(section.longestStreak)}d
          </span>
          <span className="tabular ml-auto shrink-0 font-mono text-[11px] font-medium text-foreground">
            {hoverReadout}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 border-t border-border/70 pt-2.5 first:border-t-0 first:pt-0 sm:flex-row sm:items-start sm:gap-4">
      <div className={`flex shrink-0 flex-col gap-1 sm:w-56 ${showMonths ? "sm:pt-3.5" : ""}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-expanded={true}
              aria-label={`Collapse ${section.label}`}
              title={`Collapse ${section.label}`}
              className="grid size-4 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ChevronDown className="size-3.5" />
            </button>
            {isAll ? (
              <h3 className="truncate text-[13px] font-semibold tracking-tight text-foreground">{section.label}</h3>
            ) : (
              <button
                type="button"
                onClick={() => onSelectHarness?.(section.key)}
                title={filteredHarness === section.key ? "Show all harnesses" : `Filter to ${section.label}`}
                className="group flex min-w-0 cursor-pointer items-center gap-1.5 rounded text-left transition-colors hover:text-foreground/80"
              >
                <HarnessIcon harness={section.key} color={harnessColor(section.key)} className="size-3.5" />
                <span className="truncate text-[13px] font-semibold tracking-tight text-foreground group-hover:underline">
                  {section.label}
                </span>
                {filteredHarness === section.key && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-px text-[9px] font-medium text-muted-foreground">
                    <X className="size-2.5" />
                  </span>
                )}
              </button>
            )}
          </div>
          {isAll ? (
            topHarness && (
              <span
                className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
                title={`Top harness: ${topHarness.label} (${percent(topHarness.share, 1)})`}
              >
                <HarnessIcon harness={topHarness.key} color={harnessColor(topHarness.key)} className="size-3" />
                <span className="tabular font-mono">{percent(topHarness.share, 0)}</span>
              </span>
            )
          ) : (
            <span className="tabular shrink-0 font-mono text-[11px] font-medium text-muted-foreground">
              {percent(section.share, 1)}
            </span>
          )}
        </div>

        <div className="flex items-baseline justify-between gap-2 pl-5">
          <span title={primary.title} className="tabular font-mono text-sm font-semibold tracking-tight text-foreground">
            {primary.value}
          </span>
          <span title={primary.detailTitle} className="tabular truncate font-mono text-[10.5px] text-muted-foreground">
            {primary.detail}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 pl-5 text-[11px] text-muted-foreground">
          <span>Peak</span>
          <span className="tabular truncate font-mono text-foreground/90">{peakText}</span>
        </div>

        <div className="flex items-center justify-between gap-2 pl-5 text-[11px] text-muted-foreground">
          <span>
            Active <span className="tabular font-mono text-foreground/90">{count(section.activeDays)}d</span>
          </span>
          <span>
            Streak <span className="tabular font-mono text-foreground/90">{count(section.longestStreak)}d</span>
          </span>
        </div>

        <div className="flex h-3.5 items-center pl-5">
          <div
            className="relative h-1.5 w-full rounded-full"
            style={{ background: `linear-gradient(to right, ${ramp.join(", ")})` }}
          >
            {hoveredDay && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -top-0.5 h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground ring-1 ring-background transition-[left] duration-75"
                style={{ left: `${markerPos}%`, opacity: hoveredValue > 0 ? 1 : 0.4 }}
              />
            )}
          </div>
        </div>
      </div>

      <div className="min-w-0 flex-1 overflow-hidden">
        {ready && (
          <svg
            width={svgWidth}
            height={svgHeight}
            role="img"
            aria-label={`${section.label} daily ${metric} calendar`}
            className="block"
            onMouseLeave={() => {
              tip.hide();
              onHoverDay(null);
            }}
          >
            {WEEKDAY_LABELS.map((label, row) =>
              label ? (
                <text
                  key={label}
                  x={0}
                  y={top + row * CELL_STEP + CELL_SIZE - 2}
                  className="fill-muted-foreground text-[9.5px]"
                >
                  {label}
                </text>
              ) : null,
            )}
            {showMonths &&
              months.map((month) => (
                <text
                  key={month.date}
                  x={LABEL_WIDTH + month.col * CELL_STEP}
                  y={9}
                  className="fill-muted-foreground text-[9.5px]"
                >
                  {month.label}
                </text>
              ))}
            {cells.map((c) => {
              const day = section.days.get(c.date);
              return (
                <rect
                  key={c.date}
                  x={LABEL_WIDTH + c.col * CELL_STEP}
                  y={top + c.row * CELL_STEP}
                  width={CELL_SIZE}
                  height={CELL_SIZE}
                  rx={2}
                  fill={color(metricValue(day, metric))}
                  fillOpacity={inRange(c.date) ? 1 : 0.35}
                  className="cursor-pointer"
                  onClick={() => {
                    tip.hide();
                    onSelectDay(c.date);
                  }}
                  onMouseEnter={() => onHoverDay(c.date)}
                  onMouseMove={(event) => {
                    if (hoveredDay !== c.date) onHoverDay(c.date);
                    tip.show(event, {
                      title: `${fullDay.format(localDate(c.date))} · ${section.label}`,
                      rows: [
                        { label: "Tokens", value: day ? count(day.tokens) : "0" },
                        { label: "Spend", value: money(day?.spend) },
                        { label: "Requests", value: count(day?.requests) },
                        { label: "Sessions", value: count(day?.sessions) },
                      ],
                    });
                  }}
                  onMouseLeave={() => {
                    tip.hide();
                    onHoverDay(null);
                  }}
                />
              );
            })}
            {selectedCell && (
              <rect
                x={LABEL_WIDTH + selectedCell.col * CELL_STEP + 0.5}
                y={top + selectedCell.row * CELL_STEP + 0.5}
                width={CELL_SIZE - 1}
                height={CELL_SIZE - 1}
                rx={1.5}
                fill="none"
                stroke="var(--foreground)"
                strokeWidth={1.25}
                className="pointer-events-none"
              />
            )}
            {highlightedCell && (
              <g
                className="pointer-events-none"
                style={{
                  filter: "drop-shadow(0 0 2.5px color-mix(in srgb, var(--foreground) 45%, transparent))",
                }}
              >
                <rect
                  x={LABEL_WIDTH + highlightedCell.col * CELL_STEP}
                  y={top + highlightedCell.row * CELL_STEP}
                  width={CELL_SIZE}
                  height={CELL_SIZE}
                  rx={2}
                  fill={color(metricValue(section.days.get(highlightedCell.date), metric))}
                  fillOpacity={inRange(highlightedCell.date) ? 1 : 0.35}
                />
                <rect
                  x={LABEL_WIDTH + highlightedCell.col * CELL_STEP + 0.5}
                  y={top + highlightedCell.row * CELL_STEP + 0.5}
                  width={CELL_SIZE - 1}
                  height={CELL_SIZE - 1}
                  rx={1.5}
                  fill="none"
                  stroke="var(--foreground)"
                  strokeOpacity={0.7}
                  strokeWidth={1}
                />
              </g>
            )}
          </svg>
        )}
      </div>

      {tip.node}
    </div>
  );
}

/** Stacked daily activity calendars for all harnesses and each harness. */
export function HarnessActivity({ ds, filters: f, update }: { ds: Dataset; filters: Filters; update: Update }) {
  const [metric, setMetric] = useViewState<ActivityMetric>("activity.calendar.metric", "tokens");
  const [collapsed, setCollapsed] = useViewState<Record<string, boolean>>(
    "activity.calendar.collapsed",
    DEFAULT_COLLAPSED_HARNESSES,
  );
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  const [measureRef, { width }] = useSize<HTMLDivElement>();
  const { start, end } = rangeOf(f, ds);
  const clock = useSpendClock(ds.summary.timezone, true);
  const singleDay = (f.from || f.to) && start === end ? start : "";
  const [selection, setSelection] = useViewState("activity.calendar.selection", { rangeDay: singleDay, day: "" });
  if (selection.rangeDay !== singleDay) {
    setSelection({ rangeDay: singleDay, day: "" });
  }
  const browsedDay = selection.rangeDay === singleDay ? selection.day : "";
  const selectedDay = (browsedDay === "today" ? clock.today : browsedDay) || singleDay || clock.today;
  const activeDay = hoveredDay ?? selectedDay;

  const anchorKey = `${f.from}:${f.to}`;
  const [windowNav, setWindowNav] = useState({ anchorKey, shiftWeeks: 0 });
  if (windowNav.anchorKey !== anchorKey) {
    setWindowNav({ anchorKey, shiftWeeks: 0 });
  }
  const shiftWeeks = windowNav.anchorKey === anchorKey ? windowNav.shiftWeeks : 0;

  function browseDay(date: string) {
    setSelection({ rangeDay: singleDay, day: date === clock.today ? "today" : date });
  }

  function toggleCollapse(key: string) {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  const { host, harness, model, cost, undated } = f;
  const calendarData = useMemo(
    () => ds.usageDb.harnessCalendar({ host, harness, model, cost, undated, from: "", to: "" }),
    [ds.usageDb, host, harness, model, cost, undated],
  );
  const rangeSessions = useMemo(
    () =>
      f.from || f.to
        ? ds.usageDb.harnessCalendar({ host, harness, model, cost, undated, from: f.from, to: f.to }).sessions
        : calendarData.sessions,
    [ds.usageDb, host, harness, model, cost, undated, f.from, f.to, calendarData.sessions],
  );
  const hourlyByDate = useMemo(() => {
    const byDate = new Map<string, Map<string, number[]>>();
    for (const row of ds.usageDb.hourlySpendByHarness({ host, harness, model, cost, undated: false, from: "", to: "" })) {
      let dayMap = byDate.get(row.date);
      if (!dayMap) byDate.set(row.date, (dayMap = new Map()));
      let hours = dayMap.get(row.harness);
      if (!hours) dayMap.set(row.harness, (hours = HOURS.map(() => 0)));
      if (row.hour >= 0 && row.hour < 24) hours[row.hour] += row.spend;
    }
    return byDate;
  }, [ds.usageDb, host, harness, model, cost]);

  const visibleWeeks = visibleWeekCount(width);
  const baseWindowEnd = useMemo(() => {
    if (!ds.last) return "";
    if (!f.from && !f.to) return ds.last;
    const latestStart = shiftIsoDate(ds.last, -(visibleWeeks - 1) * 7);
    if (start >= latestStart) return ds.last;
    return end || ds.last;
  }, [ds.last, f.from, f.to, start, end, visibleWeeks]);

  const minWindowEnd = useMemo(() => {
    if (!ds.first || !ds.last) return ds.last;
    const earliestFullEnd = shiftIsoDate(ds.first, (visibleWeeks - 1) * 7);
    return earliestFullEnd < ds.last ? earliestFullEnd : ds.last;
  }, [ds.first, ds.last, visibleWeeks]);

  const windowEnd = useMemo(() => {
    if (!baseWindowEnd) return "";
    if (shiftWeeks === 0) return baseWindowEnd < minWindowEnd ? minWindowEnd : baseWindowEnd;
    const shifted = shiftIsoDate(baseWindowEnd, -shiftWeeks * 7);
    if (shifted > ds.last) return ds.last;
    return shifted < minWindowEnd ? minWindowEnd : shifted;
  }, [baseWindowEnd, shiftWeeks, ds.last, minWindowEnd]);

  const cells = useMemo(() => buildWindowCells(windowEnd, visibleWeeks), [windowEnd, visibleWeeks]);
  const months = useMemo(() => monthTicks(cells), [cells]);
  const windowStart = cells[0]?.date ?? "";
  const canPageBack = Boolean(ds.first && windowStart && ds.first < windowStart);
  const canPageForward = Boolean(ds.last && windowEnd && windowEnd < ds.last);
  const hasWindowPaging = canPageBack || canPageForward;
  const stepWeeks = Math.max(4, Math.floor(visibleWeeks / 2));

  function pageWindow(deltaWeeks: number) {
    if (!baseWindowEnd) return;
    const nextShift = shiftWeeks + deltaWeeks;
    const candidateEnd = shiftIsoDate(baseWindowEnd, -nextShift * 7);
    if (candidateEnd >= ds.last) {
      const weeksToLast = Math.round((+localDate(baseWindowEnd) - +localDate(ds.last)) / (7 * 86400000));
      setWindowNav({ anchorKey, shiftWeeks: weeksToLast });
      return;
    }
    if (candidateEnd <= minWindowEnd) {
      const weeksToFirst = Math.ceil((+localDate(baseWindowEnd) - +localDate(minWindowEnd)) / (7 * 86400000));
      setWindowNav({ anchorKey, shiftWeeks: weeksToFirst });
      return;
    }
    setWindowNav({ anchorKey, shiftWeeks: nextShift });
  }

  const rangeDates = useMemo(() => dateSequence(start, end), [start, end]);

  const { all, harnesses } = useMemo(
    () => buildHarnessSections(calendarData.days, rangeSessions, rangeDates, metric),
    [calendarData.days, rangeSessions, rangeDates, metric],
  );

  const rangeLabel = formatRangeBadge(start, end);
  const windowLabel = formatRangeBadge(windowStart, windowEnd);
  const selectHarness = (name: string) => update({ harness: f.harness === name ? "" : name });
  const showAll = harnesses.length > 1;
  const topHarness = harnesses.reduce<HarnessSection | undefined>(
    (best, section) => (!best || section.metricTotal > best.metricTotal ? section : best),
    undefined,
  );
  const isCollapsed = (key: string) => (f.harness === key ? false : Boolean(collapsed[key]));
  const visibleSections = showAll ? [all, ...harnesses] : harnesses;
  const firstExpandedKey = visibleSections.find((section) => !isCollapsed(section.key))?.key;

  const hourlyRows = useMemo(() => {
    const expanded = harnesses
      .filter((section) => !isCollapsed(section.key))
      .map((section) => ({
        key: section.key,
        label: section.label,
        ramp: colorRamp(harnessColor(section.key)),
        isAll: false,
      }));
    const list =
      showAll && (!isCollapsed(all.key) || expanded.length === 0)
        ? [{ key: all.key, label: all.label, ramp: SEQ, isAll: true }, ...expanded]
        : expanded;
    return list.length ? list : [{ key: all.key, label: all.label, ramp: SEQ, isAll: true }];
  }, [harnesses, showAll, collapsed, f.harness, all.key, all.label]);

  const earliest = ds.first && ds.first < clock.today ? ds.first : clock.today;
  const latest = selectedDay > clock.today ? ds.last : clock.today;
  const hourlySpend = (
    <HarnessHourlyBreakdown
      date={activeDay}
      selectedDay={selectedDay}
      earliest={earliest}
      latest={latest}
      clock={clock}
      rows={hourlyRows}
      hourlyByDate={hourlyByDate}
      onDayChange={browseDay}
    />
  );

  return (
    <Panel
      title="Harness activity"
      icon={CalendarDays}
      note={rangeLabel}
      className="col-span-12"
      bodyClassName="gap-3"
      actions={
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={metric}
          onValueChange={(value) => value && setMetric(value as ActivityMetric)}
        >
          {METRICS.map((item) => (
            <ToggleGroupItem key={item.value} value={item.value} className="h-7 px-2 text-xs">
              {item.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      <div className="relative flex flex-col gap-3">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 flex h-0 sm:gap-4">
          <div className="hidden shrink-0 sm:block sm:w-56" />
          <div ref={measureRef} className="min-w-0 flex-1" />
        </div>
        {cells.length && harnesses.length ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 border-b border-border/70 pb-2.5">
              <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                <TopStat label="Tokens" value={compact(all.tokens)} title={count(all.tokens)} />
                <TopStat label="Spend" value={money(all.spend)} />
                <TopStat label="Active" value={`${count(all.activeDays)} / ${count(rangeDates.length)}d`} />
                <TopStat label="Harnesses" value={count(harnesses.length)} />
                <TopStat label="Sessions" value={count(all.sessions)} />
              </div>
              {hasWindowPaging ? (
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span>{windowLabel}</span>
                  <div role="group" aria-label="Calendar window" className="flex items-center rounded-md border">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Earlier period"
                      title="Earlier period"
                      disabled={!canPageBack}
                      onClick={() => pageWindow(stepWeeks)}
                    >
                      <ChevronLeft />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="border-l"
                      aria-label="Later period"
                      title="Later period"
                      disabled={!canPageForward}
                      onClick={() => pageWindow(-stepWeeks)}
                    >
                      <ChevronRight />
                    </Button>
                  </div>
                </div>
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  Click a day for hourly spend · Hover to compare across harnesses
                </span>
              )}
            </div>

            <div className="flex flex-col gap-2">
              {showAll && (
                <HeatmapBand
                  section={all}
                  ramp={SEQ}
                  cells={cells}
                  months={months}
                  weeks={visibleWeeks}
                  ready={width > 0}
                  showMonths={firstExpandedKey === all.key}
                  collapsed={isCollapsed(all.key)}
                  metric={metric}
                  filterFrom={f.from}
                  filterTo={f.to}
                  selectedDay={selectedDay}
                  hoveredDay={hoveredDay}
                  filteredHarness={f.harness}
                  topHarness={topHarness}
                  onToggleCollapse={() => toggleCollapse(all.key)}
                  onSelectDay={browseDay}
                  onHoverDay={setHoveredDay}
                />
              )}
              {harnesses.map((section) => (
                <HeatmapBand
                  key={section.key}
                  section={section}
                  ramp={colorRamp(harnessColor(section.key))}
                  cells={cells}
                  months={months}
                  weeks={visibleWeeks}
                  ready={width > 0}
                  showMonths={firstExpandedKey === section.key}
                  collapsed={isCollapsed(section.key)}
                  metric={metric}
                  filterFrom={f.from}
                  filterTo={f.to}
                  selectedDay={selectedDay}
                  hoveredDay={hoveredDay}
                  filteredHarness={f.harness}
                  onToggleCollapse={() => toggleCollapse(section.key)}
                  onSelectDay={browseDay}
                  onHoverDay={setHoveredDay}
                  onSelectHarness={selectHarness}
                />
              ))}
            </div>
            {hourlySpend}
          </>
        ) : (
          <>
            <Empty />
            {hourlySpend}
          </>
        )}
      </div>
    </Panel>
  );
}
