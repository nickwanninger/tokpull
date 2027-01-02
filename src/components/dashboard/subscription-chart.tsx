import { Receipt } from "lucide-react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { HarnessIcon } from "@/components/provider-icon";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { groups, spendOf, sum, type Dataset, type Filters, type Payer } from "@/lib/aggregate";
import { bucketLabel, money, tickMoney } from "@/lib/format";
import type { Update } from "@/lib/state";
import { feeHarnesses, monthlyFee, PAYER_LABELS } from "@/lib/subscriptions";
import type { TimelinePoint } from "@/lib/types";
import { StackTooltip } from "./chart-tooltip";
import { Empty, Legend, Panel } from "./panel";
import { config } from "./spend-chart";

export const PayerToggle = ({ value, update }: { value: Payer; update: Update }) => (
  <ToggleGroup type="single" size="sm" variant="outline" value={value} onValueChange={(v) => v && update({ payer: v as Payer })}>
    {(["self", "work", "all"] as const).map((p) => (
      <ToggleGroupItem key={p} value={p} className="h-7 px-2 text-xs">
        {PAYER_LABELS[p]}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

/** Monthly API-equivalent usage per harness against its dated fee. */
export function SubscriptionChart({
  ds,
  filters: f,
  rows,
  update,
  className = "col-span-12 lg:col-span-6",
}: {
  ds: Dataset;
  filters: Filters;
  rows: TimelinePoint[];
  update: Update;
  className?: string;
}) {
  const subs = ds.summary.subscriptions ?? {};
  const spend = spendOf(f.cost);
  const months = groups(rows, f, ds, "month");
  const names = f.harness ? [f.harness] : feeHarnesses(ds, f).length ? feeHarnesses(ds, f) : ds.harnesses;
  const series = names.flatMap((name) => {
    const color = ds.harnessColor(name);
    const icon = <HarnessIcon harness={name} color={color} className="size-3.5" />;
    return [
      { key: `${name}_v`, label: `${name} API value`, color, icon, dashed: false, name },
      ...(subs[name]?.length ? [{ key: `${name}_f`, label: `${name} fee`, color, icon, dashed: true, name }] : []),
    ];
  });
  const data = months.map((b) => ({
    date: b.date,
    ...Object.fromEntries(
      series.map((s) => [s.key, s.dashed ? monthlyFee(subs[s.name], f.payer, b.date) : sum(b.rows.filter((p) => p.harness === s.name), spend)]),
    ),
  }));
  return (
    <Panel
      title="Monthly value"
      icon={Receipt}
      note="API value vs. subscription fee"
      className={className}
      actions={<PayerToggle value={f.payer} update={update} />}
      footer="Solid: API-equivalent usage. Dashed: dated fee, prorated by calendar day. Unknown fees leave gaps."
    >
      {data.length ? (
        <>
          <ChartContainer config={config(series)} className="aspect-auto min-h-56 w-full flex-1">
            <LineChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, "month")} />
              <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={tickMoney} />
              <ChartTooltip content={<StackTooltip series={series} format={money} total={false} title={(r) => bucketLabel(String(r.date), "month")} />} />
              {series.map((s) => (
                <Line
                  key={s.key}
                  dataKey={s.key}
                  type={s.dashed ? "stepAfter" : "monotone"}
                  stroke={s.color}
                  strokeWidth={2}
                  strokeDasharray={s.dashed ? "6 4" : undefined}
                  dot={s.dashed ? false : { r: 2.5, strokeWidth: 0, fill: s.color }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ChartContainer>
          <Legend items={series} />
        </>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}
