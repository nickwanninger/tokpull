import type { Update } from "@/lib/state";
import { PieChart as PieIcon } from "lucide-react";
import { Cell, Pie, PieChart } from "recharts";
import { HarnessIcon } from "@/components/provider-icon";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { sessionCount, spendOf, sum, type Dataset, type Filters } from "@/lib/aggregate";
import { harnessColor } from "@/lib/colors";
import { compact, money } from "@/lib/format";
import type { TimelinePoint } from "@/lib/types";
import { cn } from "@/lib/utils";
import { StackTooltip } from "./chart-tooltip";
import { Empty, Panel } from "./panel";

export function HarnessSpend({
  ds,
  filters: f,
  rows,
  update,
}: {
  ds: Dataset;
  filters: Filters;
  rows: TimelinePoint[];
  update: Update;
}) {
  const spend = spendOf(f.cost);
  const values = ds.harnesses
    .map((name) => ({ name, rows: rows.filter((p) => p.harness === name) }))
    .filter((r) => r.rows.length)
    .map((r) => ({
      key: r.name,
      label: r.name,
      color: harnessColor(r.name),
      icon: <HarnessIcon harness={r.name} color={harnessColor(r.name)} className="size-3.5" />,
      value: sum(r.rows, spend),
      tokens: sum(r.rows, (p) => p.tokens.total),
      sessions: sessionCount(r.rows),
    }));
  const total = sum(values, (r) => Math.abs(r.value));
  return (
    <Panel title="Harness spend" icon={PieIcon} note="Click to filter" className="col-span-12 xl:col-span-4">
      {values.length ? (
        <div className="flex h-full flex-col gap-3">
          <div className="relative mx-auto">
            <ChartContainer config={{}} className="harness-ring aspect-square h-40">
              <PieChart>
                <ChartTooltip
                  content={({ active, payload }) => (
                    <StackTooltip
                      active={active}
                      payload={payload?.map((p) => ({ payload: { [p.name as string]: p.value, name: p.name } }))}
                      series={values}
                      format={money}
                      title={(r) => String(r.name)}
                    />
                  )}
                />
                <Pie
                  data={values.map((v) => ({ name: v.key, value: Math.abs(v.value) }))}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="68%"
                  outerRadius="100%"
                  paddingAngle={values.length > 1 ? 2 : 0}
                  stroke="var(--background)"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {values.map((v) => (
                    <Cell key={v.key} fill={v.color} className="cursor-pointer" onClick={() => update({ harness: f.harness === v.key ? "" : v.key })} />
                  ))}
                </Pie>
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="tabular font-mono text-sm font-semibold">{money(sum(values, (v) => v.value))}</span>
              <span className="text-[11px] text-muted-foreground">{values.length} {values.length === 1 ? "harness" : "harnesses"}</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="inset-table w-full text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="text-left font-medium">Harness</th>
                  <th className="text-right font-medium">Spend</th>
                  <th className="text-right font-medium">Share</th>
                  <th className="text-right font-medium">Tokens</th>
                  <th className="text-right font-medium">Sessions</th>
                </tr>
              </thead>
              <tbody className="tabular">
                {[...values]
                  .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
                  .map((v) => (
                    <tr
                      key={v.key}
                      className={cn("cursor-pointer border-t hover:bg-muted/60", f.harness === v.key && "bg-muted")}
                      onClick={() => update({ harness: f.harness === v.key ? "" : v.key })}
                    >
                      <td className="font-sans">
                        <span className="flex items-center gap-1.5">
                          <HarnessIcon harness={v.key} color={v.color} className="size-3.5" />
                          {v.label}
                        </span>
                      </td>
                      <td className="text-right">{money(v.value)}</td>
                      <td className="text-right text-muted-foreground">
                        {total ? ((Math.abs(v.value) / total) * 100).toFixed(1) : "0.0"}%
                      </td>
                      <td className="text-right text-muted-foreground">{compact(v.tokens)}</td>
                      <td className="text-right text-muted-foreground">{v.sessions}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}
