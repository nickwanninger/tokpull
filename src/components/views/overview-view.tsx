import { ArrowRight, FolderGit2 } from "lucide-react";
import { useMemo } from "react";
import type { Bucket, Dataset, Filters, ModelRow } from "@/lib/aggregate";
import { money } from "@/lib/format";
import { buildProjects, topEntry } from "@/lib/projects";
import type { Update } from "@/lib/state";
import type { TimelinePoint } from "@/lib/types";
import { CalendarHeatmap } from "@/components/dashboard/calendar-heatmap";
import { HarnessSpend } from "@/components/dashboard/harness-spend";
import { ModelSpend } from "@/components/dashboard/model-spend";
import { Empty, Panel, Swatch } from "@/components/dashboard/panel";
import { CumulativeChart, SpendChart } from "@/components/dashboard/spend-chart";
import { SubscriptionChart } from "@/components/dashboard/subscription-chart";

export function OverviewView({
  ds,
  filters: f,
  rows,
  buckets,
  models,
  update,
}: {
  ds: Dataset;
  filters: Filters;
  rows: TimelinePoint[];
  buckets: Bucket[];
  models: ModelRow[];
  update: Update;
}) {
  return (
    <>
      <SpendChart ds={ds} filters={f} rows={rows} buckets={buckets} update={update} />
      <HarnessSpend ds={ds} filters={f} rows={rows} update={update} />
      <CalendarHeatmap ds={ds} filters={f} update={update} showHourlySpend />
      <CumulativeChart ds={ds} filters={f} buckets={buckets} />
      <SubscriptionChart ds={ds} filters={f} rows={rows} update={update} />
      <ModelSpend ds={ds} filters={f} models={models} update={update} />
      <TopProjects ds={ds} filters={f} update={update} />
    </>
  );
}

function TopProjects({ ds, filters: f, update }: { ds: Dataset; filters: Filters; update: Update }) {
  const projects = useMemo(
    () => buildProjects(ds.usageDb.sessions(f), f.cost, false).sort((a, b) => b.spend - a.spend).slice(0, 10),
    [ds, f],
  );
  const max = Math.max(1e-9, ...projects.map((p) => Math.abs(p.spend)));
  return (
    <Panel
      title="Top projects"
      icon={FolderGit2}
      note="By folder and host"
      className="col-span-12 lg:col-span-6"
      actions={
        <button type="button" onClick={() => update({ view: "projects" })} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          All projects <ArrowRight className="size-3" />
        </button>
      }
    >
      {projects.length ? (
        <ul className="flex flex-col gap-1.5">
          {projects.map((p) => (
            <li key={p.key} className="grid grid-cols-[minmax(0,14rem)_1fr_5.5rem] items-center gap-2 text-xs" title={`${p.path} on ${p.hosts.join(", ")}`}>
              <span className="flex min-w-0 items-center gap-1.5">
                <Swatch color={ds.hostColor(p.hosts[0])} />
                <span className="truncate font-mono">{p.path}</span>
              </span>
              <span className="h-3.5 overflow-hidden rounded-[3px] bg-muted/50">
                <span className="block h-full" style={{ width: `${(Math.abs(p.spend) / max) * 100}%`, background: ds.harnessColor(topEntry(p.harnesses)) }} />
              </span>
              <span className="tabular text-right font-mono">{money(p.spend)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Empty label={ds.sessionCount ? "No sessions in this range" : "This summary has no session data"} />
      )}
    </Panel>
  );
}
