import { FolderGit2, FolderTree, GitBranch, ListOrdered } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { sum, type Dataset, type Filters } from "@/lib/aggregate";
import { compact, count, money } from "@/lib/format";
import { buildProjects, buildTree, topEntry, type Project } from "@/lib/projects";
import { Empty, Panel, Swatch } from "@/components/dashboard/panel";
import { SessionTable } from "@/components/sessions/session-table";
import { TranscriptSheet } from "@/components/sessions/transcript-sheet";
import type { SessionRow } from "@/lib/types";
import { ProjectIcicle } from "./project-icicle";
import { ProjectSpendChart } from "./project-spend-chart";
import { type Metric, metricOf, type Selection, selects } from "./types";
/* Project graph imports:
import { Maximize2, Minimize2, Network } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ProjectGraph } from "./project-graph";
*/

const METRICS: Metric[] = ["spend", "tokens", "sessions", "requests"];

export function ProjectsView({ ds, filters: f }: { ds: Dataset; filters: Filters }) {
  const [metric, setMetric] = useViewState<Metric>("projects.metric", "spend");
  const [merge, setMerge] = useViewState("projects.merge", false);
  const [selected, setSelected] = useViewState<Selection | null>("projects.selected", null);
  const [query, setQuery] = useViewState("projects.query", "");
  /* Project graph state:
  const [models, setModels] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setExpanded(false);
    addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [expanded]);
  */
  const sessions = useMemo(() => ds.usageDb.sessions(f), [ds, f]);
  const projects = useMemo(() => buildProjects(sessions, f.cost, merge), [sessions, f.cost, merge]);
  const tree = useMemo(() => buildTree(projects, merge), [projects, merge]);
  const inSelection = useMemo(() => projects.filter((p) => selects(selected, p, merge)), [projects, selected, merge]);
  const shown = inSelection
    .filter((p) => !query || p.path.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => metricOf(b, metric) - metricOf(a, metric));
  const single = selected?.kind === "project" ? inSelection[0] : undefined;
  const folder = selected?.kind === "folder" ? selected : null;
  const clear = () => setSelected(null);

  if (!ds.sessionCount)
    return (
      <Panel title="Projects" icon={FolderGit2} className="col-span-12">
        <Empty label="This summary has no session data. Run tokpull.py to update it." />
      </Panel>
    );

  const controls = (
    <>
      <ToggleGroup type="single" size="sm" variant="outline" value={metric} onValueChange={(v) => v && setMetric(v as Metric)}>
        {METRICS.map((m) => (
          <ToggleGroupItem key={m} value={m} className="h-7 px-2 text-xs capitalize">
            {m}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground" title="Treat the same path on different hosts as one project">
        <Switch checked={merge} onCheckedChange={setMerge} />
        Merge hosts
      </label>
    </>
  );

  return (
    <>
      {/* Project graph:
      <Panel
        title="Project graph"
        icon={Network}
        note={
          expanded && selected
            ? `Selected: ${selected.kind === "project" ? (projects.find((p) => p.key === selected.key)?.path ?? "") : selected.kind === "folder" ? selected.path : selected.kind === "host" ? selected.host : selected.model}`
            : "Hosts → folders → projects · node size shows the metric · color shows the main harness"
        }
        className={cn("col-span-12 xl:col-span-7", expanded && "fixed inset-0 z-40 border-0")}
        bodyClassName={cn("p-0", expanded && "h-full")}
        actions={
          <>
            {controls}
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch checked={models} onCheckedChange={setModels} />
              Models
            </label>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => setExpanded((e) => !e)}
              aria-label={expanded ? "Exit full view" : "Expand to full view"}
              title={expanded ? "Exit full view (Esc)" : "Expand to full view"}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </>
        }
      >
        <ProjectGraph ds={ds} tree={tree} projects={projects} metric={metric} showModels={models} selected={selected} onSelect={setSelected} />
      </Panel>
      */}
      <Panel title="Folder tree" icon={FolderTree} note="Click to zoom and select" className="col-span-12 lg:col-span-6" actions={controls}>
        <ProjectIcicle ds={ds} tree={tree} metric={metric} onSelect={setSelected} />
      </Panel>
      <div className="col-span-12 flex min-h-0 min-w-0 flex-col lg:col-span-6">
        {single ? (
          <ProjectDetail ds={ds} filters={f} project={single} onClear={clear} />
        ) : (
          <Panel
            title={folder?.path ?? "Top projects"}
            icon={folder ? FolderTree : ListOrdered}
            note={folder ? `Session spend: ${money(sum(inSelection, (p) => p.spend))}` : `${shown.length} of ${projects.length}${selected ? " · filtered by selection" : ""}`}
            className="min-h-0 flex-1"
            bodyClassName={folder ? "p-0 lg:overflow-auto" : "p-0"}
            actions={
              <>
                {selected && (
                  <button type="button" className="text-xs text-muted-foreground underline" onClick={clear}>
                    Clear selection
                  </button>
                )}
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a folder" className="h-7 w-40 text-xs" />
              </>
            }
          >
            {folder && (
              <div className="shrink-0 px-4 pt-2">
                <ProjectSpendChart ds={ds} filters={f} sessions={inSelection.flatMap((p) => p.sessions)} scope="folder" />
                <h3 className="border-t pt-2 text-xs font-medium">Top projects · {shown.length} of {inSelection.length}</h3>
              </div>
            )}
            <ProjectRanking ds={ds} projects={shown} metric={metric} onSelect={(p) => setSelected({ kind: "project", key: p.key })} />
          </Panel>
        )}
      </div>
    </>
  );
}

/** Projects ranked by the metric. Fills the column when no project is selected. */
function ProjectRanking({ ds, projects, metric, onSelect }: { ds: Dataset; projects: Project[]; metric: Metric; onSelect: (p: Project) => void }) {
  const format = metric === "spend" ? money : metric === "tokens" ? compact : count;
  const max = Math.max(1e-9, ...projects.map((p) => Math.abs(metricOf(p, metric))));
  if (!projects.length) return <Empty label="No projects match" />;
  return (
    <div className="min-h-24 max-h-[28rem] flex-1 overflow-auto py-1 lg:max-h-none">
      {projects.map((p) => {
        const v = metricOf(p, metric);
        return (
          <button
            key={p.key}
            type="button"
            onClick={() => onSelect(p)}
            title={`${p.path} · ${p.hosts.join(", ")} · last active ${p.last ?? "—"}`}
            className="grid w-full grid-cols-[minmax(0,1fr)_6rem_4.5rem] items-center gap-2 px-4 py-1 text-left text-xs hover:bg-muted/60"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Swatch color={ds.harnessColor(topEntry(p.harnesses))} />
              <span className="truncate font-mono">{p.path}</span>
            </span>
            <span className="h-2 overflow-hidden rounded-sm bg-muted">
              <span className="block h-full bg-[var(--seq-3)]" style={{ width: `${(Math.abs(v) / max) * 100}%` }} />
            </span>
            <span className="tabular text-right font-mono">{format(v)}</span>
          </button>
        );
      })}
    </div>
  );
}

function ProjectDetail({ ds, filters, project: p, onClear }: { ds: Dataset; filters: Filters; project: Project; onClear: () => void }) {
  const [open, setOpen] = useState<SessionRow>();
  const closeTranscript = useCallback(() => setOpen(undefined), []);
  const models = [...p.models].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1e-9, ...models.map(([, v]) => Math.abs(v)));
  return (
    <Panel
      title={p.path}
      icon={FolderGit2}
      note={p.hosts.join(", ")}
      className="min-h-0 flex-1"
      bodyClassName="lg:overflow-auto"
      actions={
        <button type="button" className="text-xs text-muted-foreground underline" onClick={onClear}>
          Clear selection
        </button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-md border bg-border">
          {[
            ["Spend", money(p.spend)],
            ["Sessions", count(p.sessions.length)],
            ["Tokens", compact(p.tokens)],
            ["Requests", count(p.requests)],
            ["Tool calls", count(p.tools)],
            ["Active", p.first && p.last ? (p.first === p.last ? p.first : `${p.first} → ${p.last}`) : "—"],
          ].map(([label, value]) => (
            <div key={label} className="bg-background px-3 py-2">
              <div className="text-[10px] tracking-wider text-muted-foreground uppercase">{label}</div>
              <div className="tabular truncate font-mono text-sm">{value}</div>
            </div>
          ))}
        </div>
        <ProjectSpendChart ds={ds} filters={filters} sessions={p.sessions} scope="project" />
        {p.branches.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <GitBranch className="size-3.5 text-muted-foreground" />
            {p.branches.map((b) => (
              <Badge key={b} variant="outline" className="font-mono text-[10px]">
                {b}
              </Badge>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-1">
          <div className="text-[10px] tracking-wider text-muted-foreground uppercase">Models · spend split evenly within multi-model sessions</div>
          {models.slice(0, 8).map(([m, v]) => (
            <div key={m} className="grid grid-cols-[minmax(0,10rem)_1fr_5rem] items-center gap-2 text-xs">
              <span className="truncate font-mono">{m}</span>
              <span className="h-2 overflow-hidden rounded-sm bg-muted">
                <span className="block h-full" style={{ width: `${(Math.abs(v) / max) * 100}%`, background: ds.modelColor(m) }} />
              </span>
              <span className="tabular text-right font-mono">{money(v)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="-mx-4 mt-3 border-t">
        <SessionTable ds={ds} sessions={p.sessions} mode={filters.cost} compact onOpen={setOpen} />
      </div>
      {open && <TranscriptSheet ds={ds} session={open} mode={filters.cost} onClose={closeTranscript} />}
    </Panel>
  );
}
