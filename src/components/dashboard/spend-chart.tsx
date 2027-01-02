import { BarChart3, LineChart as LineIcon } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, LineChart, XAxis, YAxis } from "recharts";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  rangeOf,
  seriesFor,
  spendOf,
  sum,
  type Breakdown,
  type Bucket,
  type CostMode,
  type Dataset,
  type Filters,
  type Grain,
} from "@/lib/aggregate";
import { SLOTS } from "@/lib/colors";
import { bucketLabel, money, tickMoney } from "@/lib/format";
import type { Update } from "@/lib/state";
import { cumulativeFees, feeHarnesses, PAYER_LABELS, totalMonthlyFee } from "@/lib/subscriptions";
import type { TimelinePoint } from "@/lib/types";
import { StackTooltip, type TipSeries } from "./chart-tooltip";
import { Empty, Legend, Panel } from "./panel";

/** Series for a breakdown. Keys are CSS-safe ids; colors follow the entity. */
export function breakdownSeries(rows: TimelinePoint[], by: Breakdown, ds: Dataset, cost: CostMode) {
  if (by === "harness") {
    return seriesFor(rows, (p) => p.harness, ds.harnesses, ds.harnessColor).map((s) => ({
      ...s,
      icon: s.key === "other" ? undefined : <HarnessIcon harness={s.label} color={s.color} className="size-3.5" />,
    }));
  }
  if (by === "host") return seriesFor(rows, (p) => p.host, ds.hosts, ds.hostColor);
  // Models with no spend have no visible mark, so they get no series.
  const spend = spendOf(cost);
  return seriesFor(rows.filter((p) => spend(p) !== 0), (p) => p.model, ds.rankedModels, ds.modelColor, Infinity).map((s) => ({
    ...s,
    icon: s.key === "other" ? undefined : <ModelIcon model={s.label} color={s.color} tint className="size-3.5" />,
  }));
}

export const GrainToggle = ({ value, onChange }: { value: Grain; onChange: (g: Grain) => void }) => (
  <ToggleGroup type="single" size="sm" variant="outline" value={value} onValueChange={(v) => v && onChange(v as Grain)}>
    {(["day", "week", "month"] as const).map((g) => (
      <ToggleGroupItem key={g} value={g} className="h-7 px-2 text-xs capitalize">
        {g}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

export const config = (series: TipSeries[]): ChartConfig =>
  Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }]));

const FEE_COLOR = SLOTS[3];

export function SpendChart({
  ds,
  filters: f,
  rows,
  buckets,
  update,
  breakdown,
  className = "col-span-12 xl:col-span-8",
}: {
  ds: Dataset;
  filters: Filters;
  rows: TimelinePoint[];
  buckets: Bucket[];
  update: Update;
  /** Fixed breakdown; omit to show the breakdown toggle. */
  breakdown?: Breakdown;
  className?: string;
}) {
  const by = breakdown ?? f.breakdown;
  const spend = spendOf(f.cost);
  const series = breakdownSeries(rows, by, ds, f.cost);
  const fees = f.grain === "month" && feeHarnesses(ds, f).length > 0;
  const feeLabel = `${PAYER_LABELS[f.payer]} subscriptions`;
  const data = buckets.map((b) => ({
    date: b.date,
    ...Object.fromEntries(series.map((s) => [s.key, sum(b.rows.filter(s.match), spend)])),
    ...(fees ? { fee: totalMonthlyFee(ds, f, b.date) } : {}),
  }));
  const tipSeries = fees ? [...series, { key: "fee", label: feeLabel, color: FEE_COLOR }] : series;
  const select = (key: string) => {
    const s = series.find((x) => x.key === key);
    if (!s || s.key === "other") return;
    update({ [by]: s.label });
  };
  return (
    <Panel
      title="Spend over time"
      icon={BarChart3}
      note={`by ${by}`}
      className={className}
      actions={
        <>
          {!breakdown && (
            <ToggleGroup type="single" size="sm" variant="outline" value={by} onValueChange={(v) => v && update({ breakdown: v as Breakdown })}>
              {(["model", "harness", "host"] as const).map((b) => (
                <ToggleGroupItem key={b} value={b} className="h-7 px-2 text-xs capitalize">
                  {b}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          <GrainToggle value={f.grain} onChange={(grain) => update({ grain })} />
        </>
      }
    >
      {data.length ? (
        <>
          <ChartContainer config={config(tipSeries)} className="aspect-auto min-h-72 w-full flex-1">
            <ComposedChart data={data} margin={{ left: 4, right: 4, top: 8 }} barCategoryGap="8%">
              <CartesianGrid vertical={false} stroke="var(--grid)" strokeOpacity={0.7} />
              <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
              <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={tickMoney} />
              <ChartTooltip
                cursor={{ style: { stroke: "var(--foreground)", strokeOpacity: 0.45 }, strokeWidth: 1 }}
                content={<StackTooltip series={tipSeries} format={money} title={(r) => bucketLabel(String(r.date), f.grain)} />}
              />
              {/* The default shape lets Recharts skip empty segments in long date ranges. */}
              {series.map((s) => (
                <Bar
                  key={s.key}
                  stackId="a"
                  dataKey={s.key}
                  fill={s.color}
                  isAnimationActive={false}
                  className="cursor-pointer"
                  onClick={() => select(s.key)}
                />
              ))}
              {fees && (
                <Line dataKey="fee" type="stepAfter" stroke={FEE_COLOR} strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={false} connectNulls={false} />
              )}
            </ComposedChart>
          </ChartContainer>
          {by !== "model" && (
            <Legend
              items={[...series, ...(fees ? [{ key: "fee", label: feeLabel, color: FEE_COLOR, dashed: true }] : [])]}
              onSelect={(k) => k !== "fee" && select(k)}
            />
          )}
        </>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}

export function CumulativeChart({ ds, filters: f, buckets }: { ds: Dataset; filters: Filters; buckets: Bucket[] }) {
  const all = [
    { key: "recorded", label: "Recorded", color: SLOTS[2], get: spendOf("recorded") },
    { key: "estimated", label: "Estimates", color: SLOTS[6], get: spendOf("estimated") },
    { key: "known", label: "Known spend", color: SLOTS[0], get: spendOf("combined") },
  ];
  const series = f.cost === "combined" ? all : all.filter((s) => s.key === f.cost);
  const running = Object.fromEntries(series.map((s) => [s.key, 0]));
  const { start, end } = rangeOf(f, ds);
  const fees = feeHarnesses(ds, f).length ? cumulativeFees(ds, f, buckets.map((b) => b.date), start, end) : null;
  const feeLabel = `${PAYER_LABELS[f.payer]} subscriptions`;
  const data = buckets.map((b, i) => ({
    date: b.date,
    ...Object.fromEntries(series.map((s) => [s.key, (running[s.key] += sum(b.rows, s.get))])),
    ...(fees ? { fee: fees[i] } : {}),
  }));
  const legend = [...series, ...(fees ? [{ key: "fee", label: feeLabel, color: FEE_COLOR, dashed: true }] : [])];
  return (
    <Panel title="Cumulative spend" icon={LineIcon} note="Selected period" className="col-span-12 lg:col-span-6">
      {data.length ? (
        <>
          <ChartContainer config={config(legend)} className="aspect-auto min-h-56 w-full flex-1">
            <LineChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
              <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={tickMoney} />
              <ChartTooltip
                content={<StackTooltip series={legend} format={money} total={false} title={(r) => "Through " + bucketLabel(String(r.date), f.grain)} />}
              />
              {series.map((s) => (
                <Line key={s.key} dataKey={s.key} type="monotone" stroke={s.color} strokeWidth={2} dot={false} isAnimationActive={false} />
              ))}
              {fees && <Line dataKey="fee" type="linear" stroke={FEE_COLOR} strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={false} />}
            </LineChart>
          </ChartContainer>
          {legend.length > 1 && <Legend items={legend} />}
        </>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}
