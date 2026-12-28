import { CircleDollarSign, Gauge, Trophy } from "lucide-react";
import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { rangeOf, type Dataset, type Filters } from "@/lib/aggregate";
import { HARNESS_COLORS, SLOTS } from "@/lib/colors";
import { count, localDate, money, tickMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { fullWindowValue, limitSamples, limitSegments, limitWindows, windowValues, WEEK_MS, type LimitKind } from "@/lib/limits";
import { Empty, Legend, Panel } from "./panel";

const SERIES: { kind: LimitKind; label: string; color: string }[] = [
  { kind: "5h", label: "5-hour window", color: SLOTS[2] },
  { kind: "weekly", label: "Weekly window", color: HARNESS_COLORS.codex },
];
const stamp = (t: number, time = false) =>
  new Date(t).toLocaleString("en-US", time ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });
const WEEK = WEEK_MS;
/** Codex reports whole percents. Below this use, the full-week value is rough. */
const ROUGH_PEAK = 5;
const isGpt = (model: string) => model.toLowerCase().startsWith("gpt-");

export function LimitsView({ ds, filters: f }: { ds: Dataset; filters: Filters }) {
  const samples = useMemo(() => limitSamples(ds.summary.limits), [ds]);
  const { start: from, end: to } = rangeOf(f, ds);
  const start = localDate(from || ds.first).getTime();
  const end = Math.min(localDate(to || ds.last).getTime() + 86400000, Date.now());
  const lines = SERIES.map((s) => {
    const points: { t: number; v: number | null }[] = [];
    let previous: number | null = null;
    for (const [a, b, v] of limitSegments(samples.filter((r) => r.kind === s.kind), start, end)) {
      if (previous !== null && previous !== a) points.push({ t: (previous + a) / 2, v: null });
      points.push({ t: a, v }, { t: b, v });
      previous = b;
    }
    return { ...s, points };
  });
  const inRange = samples.filter((r) => r.t >= start && r.t < end);
  const windows = limitWindows(samples, "weekly").filter((w) => w.peak > 0 && w.reset > start && w.reset - WEEK < end);
  const average = windows.length ? windows.reduce((a, w) => a + w.peak, 0) / windows.length : 0;
  const values = useMemo(() => {
    const hours = ds.usageDb
      .hourlySpend({ from: "", to: "", host: "", harness: "", model: "", undated: false, cost: f.cost })
      .filter((h) => isGpt(h.model))
      .map((h) => ({ t: new Date(`${h.date}T${String(h.hour).padStart(2, "0")}:00:00`).getTime(), spend: h.spend }));
    return windowValues(limitWindows(samples, "weekly"), hours, Date.now());
  }, [ds, samples, f.cost]).filter((v) => v.reset > start && v.start < end);
  const fullValue = fullWindowValue(values);
  const now = samples.at(-1);
  const latest = (kind: LimitKind) => [...samples].reverse().find((s) => s.kind === kind);
  return (
    <>
      <Panel
        title="Codex limits"
        icon={Gauge}
        note={`${count(inRange.length)} samples`}
        className="col-span-12 xl:col-span-8"
        footer="Use holds until the next sample or the window reset. Old logs have no reset time; their value holds for one window length."
      >
        {lines.some((l) => l.points.length) ? (
          <>
            <ChartContainer config={{}} className="aspect-auto min-h-72 w-full flex-1">
              <LineChart margin={{ left: 4, right: 8, top: 8 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="t" type="number" domain={[start, end]} ticks={[0, 1, 2, 3, 4, 5].map((i) => start + ((end - start) * i) / 5)} tickLine={false} axisLine={false} tickFormatter={(t) => stamp(t, end - start <= 2 * 86400000)} />
                <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickLine={false} axisLine={false} width={40} tickFormatter={(v) => `${v}%`} />
                <ChartTooltip
                  content={({ active, payload, label }) =>
                    active && payload?.length ? (
                      <div className="rounded-md border bg-popover px-2.5 py-2 text-xs shadow-lg">
                        <div className="mb-1 font-medium">{stamp(Number(label), true)}</div>
                        {payload.map((p) => (
                          <div key={String(p.name)} className="flex justify-between gap-4">
                            <span className="text-muted-foreground">{p.name}</span>
                            <span className="tabular font-mono">{p.value === null ? "—" : `${p.value}%`}</span>
                          </div>
                        ))}
                      </div>
                    ) : null
                  }
                />
                {lines.map((l) => (
                  <Line key={l.kind} data={l.points} dataKey="v" name={l.label} type="linear" stroke={l.color} strokeWidth={l.kind === "weekly" ? 2 : 1.25} dot={false} connectNulls={false} isAnimationActive={false} />
                ))}
              </LineChart>
            </ChartContainer>
            <Legend items={SERIES.map((s) => ({ key: s.kind, label: s.label, color: s.color }))} />
          </>
        ) : (
          <Empty label={samples.length ? "No samples in this range" : "No Codex limit samples yet"} />
        )}
      </Panel>
      <Panel title="Current use" icon={Gauge} note={now ? `as of ${stamp(now.t, true)}` : undefined} className="col-span-12 xl:col-span-4">
        <div className="flex flex-col gap-4">
          {SERIES.map((s) => {
            const r = latest(s.kind);
            const reset = r?.reset ?? (r ? r.t + r.minutes * 60000 : null);
            const live = r && reset !== null && reset > Date.now();
            const used = live ? r.used : 0;
            return (
              <div key={s.kind} className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="text-muted-foreground">{s.label}</span>
                  <span className="tabular font-mono text-lg font-semibold">{r ? `${used}%` : "—"}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-sm bg-muted">
                  <div className="h-full" style={{ width: `${used}%`, background: s.color }} />
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {!r ? "No samples" : live ? `Resets ${stamp(reset!, true)}` : "Window reset since the last sample"}
                </div>
              </div>
            );
          })}
          {windows.length > 0 && (
            <div className="text-xs text-muted-foreground">
              Average weekly peak <span className="tabular font-mono text-foreground">{Math.round(average)}%</span> over {windows.length} windows
            </div>
          )}
        </div>
      </Panel>
      <Panel
        title="Weekly window peaks"
        icon={Trophy}
        note={windows.length ? `Avg ${Math.round(average)}% · ${windows.length} windows` : undefined}
        className="col-span-12"
        footer="Faded bars: the window restarted before its reset time. Windows without use are not shown."
      >
        {windows.length ? (
          <ChartContainer config={{}} className="aspect-auto min-h-56 w-full flex-1">
            <BarChart data={windows.map((w) => ({ ...w, label: stamp(w.reset) }))} margin={{ left: 4, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis domain={[0, 100]} ticks={[0, 50, 100]} tickLine={false} axisLine={false} width={40} tickFormatter={(v) => `${v}%`} />
              <ReferenceLine y={average} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.6 }}
                content={({ active, payload }) => {
                  const w = active && payload?.[0]?.payload;
                  return w ? (
                    <div className="rounded-md border bg-popover px-2.5 py-2 text-xs shadow-lg">
                      <div className="mb-1 font-medium">Window to {stamp(w.reset, true)}</div>
                      <div>Peak used <span className="font-mono">{w.peak}%</span></div>
                      <div className="text-muted-foreground">Ended {w.endedEarly ? `early, ${stamp(w.endedEarly, true)}` : "at reset"}</div>
                      <div className="text-muted-foreground">{count(w.samples)} samples</div>
                    </div>
                  ) : null;
                }}
              />
              <Bar dataKey="peak" radius={[3, 3, 0, 0]} isAnimationActive={false}>
                {windows.map((w) => (
                  <Cell key={w.reset} fill={HARNESS_COLORS.codex} fillOpacity={w.endedEarly ? 0.4 : 1} />
                ))}
              </Bar>
            </BarChart>
          </ChartContainer>
        ) : (
          <Empty label={samples.length ? "No weekly use in this range" : "No Codex limit samples yet"} />
        )}
      </Panel>
      <Panel
        title="GPT spend per weekly window"
        icon={CircleDollarSign}
        note={values.length ? `${money(values.reduce((a, v) => a + v.spend, 0))} over ${values.length} windows` : undefined}
        className="col-span-12 xl:col-span-8"
        footer="Spend on gpt- models in all harnesses, at API rates. Daily spend is split by hourly request counts. A window starts one week before its reset and stops at the next window if Codex reset it early."
      >
        {values.length ? (
          <ChartContainer config={{}} className="aspect-auto min-h-56 w-full flex-1">
            <BarChart data={values.map((v) => ({ ...v, label: stamp(v.reset) }))} margin={{ left: 4, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={tickMoney} />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.6 }}
                content={({ active, payload }) => {
                  const v = active && payload?.[0]?.payload;
                  return v ? (
                    <div className="rounded-md border bg-popover px-2.5 py-2 text-xs shadow-lg">
                      <div className="mb-1 font-medium">{stamp(v.start, true)} to {stamp(v.end, true)}</div>
                      <div>GPT spend <span className="font-mono">{money(v.spend)}</span></div>
                      <div>Peak used <span className="font-mono">{v.peak}%</span></div>
                      <div>At 100% <span className="font-mono">{money(v.full)}</span>{v.peak < ROUGH_PEAK && <span className="text-muted-foreground"> (rough)</span>}</div>
                    </div>
                  ) : null;
                }}
              />
              <Bar dataKey="spend" radius={[3, 3, 0, 0]} isAnimationActive={false}>
                {values.map((v) => (
                  <Cell key={v.reset} fill={HARNESS_COLORS.codex} fillOpacity={v.end < v.reset - 3600000 ? 0.4 : 1} />
                ))}
              </Bar>
            </BarChart>
          </ChartContainer>
        ) : (
          <Empty label={samples.length ? "No weekly use in this range" : "No Codex limit samples yet"} />
        )}
      </Panel>
      <Panel
        title="Value of a full week"
        icon={CircleDollarSign}
        className="col-span-12 xl:col-span-4"
        footer={`At 100%: window spend divided by peak use. Gray rows used under ${ROUGH_PEAK}%; whole-percent rounding makes them rough.`}
      >
        {values.length ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="tabular font-mono text-2xl font-semibold">{money(fullValue)}</span>
              <span className="text-xs text-muted-foreground">
                GPT spend per full weekly allowance: total spend over total use in {values.length} windows
              </span>
            </div>
            <div className="max-h-72 min-h-0 flex-1 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-background text-[10px] text-muted-foreground uppercase">
                  <tr>
                    <th className="pb-1 text-left font-medium">Reset</th>
                    <th className="pb-1 text-right font-medium">Used</th>
                    <th className="pb-1 text-right font-medium">Spend</th>
                    <th className="pb-1 text-right font-medium">At 100%</th>
                  </tr>
                </thead>
                <tbody className="tabular font-mono">
                  {[...values].reverse().map((v) => (
                    <tr key={v.reset} className={cn("border-t", v.peak < ROUGH_PEAK && "text-muted-foreground")}>
                      <td className="py-1 font-sans">{stamp(v.reset)}</td>
                      <td className="py-1 text-right">{v.peak}%</td>
                      <td className="py-1 text-right">{money(v.spend)}</td>
                      <td className="py-1 text-right">{money(v.full)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <Empty label="No weekly use in this range" />
        )}
      </Panel>
    </>
  );
}
