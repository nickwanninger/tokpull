import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useViewState } from "@/hooks/use-view-state";
import { StackTooltip } from "@/components/dashboard/chart-tooltip";
import { GrainToggle, config } from "@/components/dashboard/spend-chart";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { groups, sum, type Dataset, type Filters, type Grain } from "@/lib/aggregate";
import { SLOTS } from "@/lib/colors";
import { bucketLabel, money, tickMoney } from "@/lib/format";
import type { SessionRow } from "@/lib/types";

const SERIES = [{ key: "spend", label: "Spend", color: SLOTS[0] }];

export function ProjectSpendChart({ ds, filters, sessions, scope }: {
  ds: Dataset;
  filters: Filters;
  sessions: SessionRow[];
  scope: "folder" | "project";
}) {
  const [grain, setGrain] = useViewState<Grain>(`projects.${scope}.grain`, "week");
  const rows = ds.usageDb.projectSpendByDate(sessions, filters);
  const data = groups(rows, filters, ds, grain).map((b) => ({ date: b.date, spend: sum(b.rows, (r) => r.spend) }));
  return (
    <section className="shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium">Spend over time</h3>
        <GrainToggle value={grain} onChange={setGrain} />
      </div>
      {data.length ? (
        <ChartContainer config={config(SERIES)} className="h-44 w-full aspect-auto">
          <BarChart data={data} margin={{ left: 0, right: 4, top: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={16} tickFormatter={(d) => bucketLabel(d, grain)} />
            <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={tickMoney} />
            <ChartTooltip content={<StackTooltip series={SERIES} format={money} title={(r) => bucketLabel(String(r.date), grain)} />} />
            <Bar dataKey="spend" fill={SERIES[0].color} maxBarSize={28} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>
      ) : (
        <p className="py-4 text-xs text-muted-foreground">No dated spend in this range</p>
      )}
    </section>
  );
}
