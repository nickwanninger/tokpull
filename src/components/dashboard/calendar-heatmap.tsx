import { CalendarDays } from "lucide-react";
import { useMemo } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { rangeOf, type Dataset, type Filters } from "@/lib/aggregate";
import { quantizer, SEQ } from "@/lib/colors";
import { compact, count, fmtDate, localDate, money } from "@/lib/format";
import type { Update } from "@/lib/state";
import { useSize } from "@/hooks/use-size";
import { useFloatingTip } from "./floating-tip";
import { HourlySpendStrip, useSpendClock } from "./hourly-spend-strip";
import { Empty, Panel } from "./panel";

type Metric = "spend" | "requests" | "tokens" | "sessions";
const DAYS = ["Mon", "", "Wed", "", "Fri", "", ""];

interface Day {
  spend: number;
  requests: number;
  tokens: number;
  sessions: number;
}

/** Daily metrics and the selected day. */
export function CalendarHeatmap({ ds, filters: f, update, showHourlySpend }: {
  ds: Dataset;
  filters: Filters;
  update: Update;
  showHourlySpend?: boolean;
}) {
  const [metric, setMetric] = useViewState<Metric>(`${f.view}.calendar.metric`, "spend");
  const [ref, { width }] = useSize<HTMLDivElement>();
  const tip = useFloatingTip();
  const { start, end } = rangeOf(f, ds);
  const clock = useSpendClock(ds.summary.timezone, showHourlySpend === true);
  const singleDay = (f.from || f.to) && start === end ? start : "";
  const [selection, setSelection] = useViewState(`${f.view}.calendar.selection`, { rangeDay: singleDay, day: "" });
  if (selection.rangeDay !== singleDay) {
    setSelection({ rangeDay: singleDay, day: "" });
  }
  const browsedDay = selection.rangeDay === singleDay ? selection.day : "";
  const selectedDay = (browsedDay === "today" ? clock.today : browsedDay) || singleDay || clock.today;
  const firstDay = showHourlySpend ? ds.first : start;
  const lastDay = showHourlySpend ? ds.last : end;
  const { host, harness, model, cost, undated } = f;
  const from = showHourlySpend ? "" : f.from;
  const to = showHourlySpend ? "" : f.to;
  const days = useMemo(() => new Map(
    ds.usageDb.calendar({ host, harness, model, cost, undated, from, to }).map((day) => [day.date, day]),
  ), [ds.usageDb, host, harness, model, cost, undated, from, to]);

  function browseDay(date: string) {
    setSelection({ rangeDay: singleDay, day: date === clock.today ? "today" : date });
  }

  const hourlySpend = showHourlySpend && (
    <HourlySpendStrip ds={ds} filters={f} date={selectedDay} clock={clock} onDayChange={browseDay} />
  );
  if (!firstDay || !lastDay) {
    return hourlySpend ? <Panel title="Daily calendar" icon={CalendarDays} className="col-span-12">{hourlySpend}</Panel> : null;
  }

  const value = (d?: Day) =>
    !d ? 0 : metric === "spend" ? d.spend : metric === "requests" ? d.requests : metric === "tokens" ? d.tokens : d.sessions;
  const format = metric === "spend" ? money : metric === "tokens" ? compact : count;
  const color = quantizer([...days.values()].map(value));

  // Columns are weeks that start on Monday.
  const first = localDate(firstDay);
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const cells: { date: string; col: number; row: number }[] = [];
  for (const d = new Date(first), last = localDate(lastDay); d <= last; d.setDate(d.getDate() + 1)) {
    const date = fmtDate(d);
    const index = Math.round((+d - +first) / 86400000);
    if (date >= firstDay) cells.push({ date, col: Math.floor(index / 7), row: index % 7 });
  }
  const weeks = (cells.at(-1)?.col ?? 0) + 1;
  const left = 28;
  const top = 16;
  const gap = 3;
  const cell = Math.max(6, Math.min(18, Math.floor((width - left) / weeks) - gap));
  const months = cells.filter((c) => c.date.endsWith("-01") || c === cells[0]);

  const inRange = (date: string) => date >= start && date <= end;
  const rangeCells = cells.filter((c) => inRange(c.date));
  const active = rangeCells.filter((c) => value(days.get(c.date)) > 0);
  let longest = 0;
  let run = 0;
  for (const c of rangeCells) {
    run = value(days.get(c.date)) > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const total = rangeCells.reduce((a, c) => a + value(days.get(c.date)), 0);
  const peak = rangeCells.reduce<{ date: string; v: number }>((best, c) => {
    const v = value(days.get(c.date));
    return v > best.v ? { date: c.date, v } : best;
  }, { date: "", v: 0 });

  return (
    <Panel
      title="Daily calendar"
      icon={CalendarDays}
      note={showHourlySpend ? "Click a day to see hourly spend" : "Click a day to filter"}
      className="col-span-12"
      actions={
        <ToggleGroup type="single" size="sm" variant="outline" value={metric} onValueChange={(v) => v && setMetric(v as Metric)}>
          {(["spend", "requests", "tokens", "sessions"] as const).map((m) => (
            <ToggleGroupItem key={m} value={m} className="h-7 px-2 text-xs capitalize">
              {m}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      <div className="mb-2 flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>
          Total <span className="tabular font-mono text-foreground">{format(total)}</span>
        </span>
        <span>
          Active days <span className="tabular font-mono text-foreground">{active.length}</span> / {rangeCells.length}
        </span>
        <span>
          Longest streak <span className="tabular font-mono text-foreground">{longest}</span> days
        </span>
        {peak.date && (
          <span>
            Peak <span className="tabular font-mono text-foreground">{format(peak.v)}</span> on {peak.date}
          </span>
        )}
      </div>
      <div ref={ref} className="w-full overflow-x-auto">
        {cells.length && width ? (
          <svg width={left + weeks * (cell + gap)} height={top + 7 * (cell + gap)} className="block">
            {DAYS.map((d, i) =>
              d ? (
                <text key={d} x={0} y={top + i * (cell + gap) + cell - 1} className="fill-muted-foreground text-[10px]">
                  {d}
                </text>
              ) : null,
            )}
            {months.map((m) => (
              <text key={m.date} x={left + m.col * (cell + gap)} y={10} className="fill-muted-foreground text-[10px]">
                {localDate(m.date).toLocaleDateString("en-US", { month: "short" })}
              </text>
            ))}
            {cells.map((c) => {
              const d = days.get(c.date);
              const filtered = singleDay === c.date;
              const selected = showHourlySpend ? selectedDay === c.date : filtered;
              return (
                <rect
                  key={c.date}
                  x={left + c.col * (cell + gap)}
                  y={top + c.row * (cell + gap)}
                  width={cell}
                  height={cell}
                  rx={2}
                  fill={color(value(d))}
                  fillOpacity={inRange(c.date) ? 1 : 0.35}
                  stroke={selected ? "var(--foreground)" : "none"}
                  strokeWidth={1.5}
                  className="cursor-pointer"
                  onClick={() => {
                    tip.hide();
                    if (showHourlySpend) browseDay(c.date);
                    else update(filtered ? { from: "", to: "" } : { from: c.date, to: c.date });
                  }}
                  onMouseMove={(e) =>
                    tip.show(e, {
                      title: localDate(c.date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
                      rows: [
                        { label: "Spend", value: money(d?.spend) },
                        { label: "Requests", value: count(d?.requests) },
                        { label: "Tokens", value: compact(d?.tokens) },
                        { label: "Sessions", value: count(d?.sessions) },
                      ],
                    })
                  }
                  onMouseLeave={tip.hide}
                />
              );
            })}
          </svg>
        ) : (
          <Empty />
        )}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
        Less
        {SEQ.map((c) => (
          <i key={c} className="inline-block size-2.5 rounded-[2px]" style={{ background: c }} />
        ))}
        More
      </div>
      {hourlySpend}
      {tip.node}
    </Panel>
  );
}
