import { ArrowDown, PanelLeft, ScatterChart } from "lucide-react";
import { useCallback, useDeferredValue, useId, useMemo, type ReactNode } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { Empty, Panel } from "@/components/dashboard/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { chartModels, FULL_WINDOW, makePlot, plotFrontier, unreleasedModelIds, type PlotMetric, type PlotMode, type PlotWindow } from "@/lib/benchmark-plot";
import type { Placement } from "@/lib/benchmarks";
import { money, percent } from "@/lib/format";
import type { Benchmarks } from "@/lib/types";
import { cn } from "@/lib/utils";
import { BenchmarkModelPicker, modelSearch } from "./benchmark-model-picker";
import { BenchmarkPlot } from "./benchmark-plot";

type Scale = "linear" | "log";

export function PricePerformance({ bench, index, label, placements, usageFamilies, releaseCutoff, picker, source, actions, onShowTables }: {
  bench: Benchmarks;
  index: string;
  label: string;
  placements: Placement[];
  usageFamilies: ReadonlySet<string>;
  releaseCutoff: string;
  picker: ReactNode;
  source: ReactNode;
  actions?: ReactNode;
  onShowTables: () => void;
}) {
  const [mode, setMode] = useViewState<PlotMode>("benchmarks.plot.mode", "cost");
  const [metric, setMetric] = useViewState<PlotMetric>("benchmarks.plot.metric", "score");
  const [scale, setScale] = useViewState<Scale>("benchmarks.plot.scale", "linear");
  const [lowerRight, setLowerRight] = useViewState("benchmarks.plot.lowerRight", true);
  const [showFrontier, setShowFrontier] = useViewState("benchmarks.plot.showFrontier", true);
  const [selection, setSelection] = useViewState<ReadonlySet<string> | "used" | null>("benchmarks.plot.selection", null);
  const [highlight, setHighlight] = useViewState("benchmarks.plot.highlight", "");
  const deferredHighlight = useDeferredValue(highlight);
  const [dragZoom, setDragZoom] = useViewState("benchmarks.plot.dragZoom", false);
  const [windows, setWindows] = useViewState<Record<string, PlotWindow>>("benchmarks.plot.windows", {});
  const [sidebar, setSidebar] = useViewState("benchmarks.plot.sidebar", () => matchMedia("(min-width: 64rem)").matches);
  const sidebarId = useId();

  const log = mode === "cost" && scale === "log";
  const selected = selection === "used" ? usageFamilies : selection;
  const zoomKey = selection === "used"
    ? JSON.stringify([index, mode, mode === "cost" ? scale : metric, ...[...usageFamilies].sort()])
    : `${index}:${mode}:${mode === "cost" ? scale : metric}`;
  const zoom = windows[zoomKey];
  const changeZoom = useCallback((update: (view: PlotWindow) => PlotWindow) => {
    setWindows((current) => {
      const next = update(current[zoomKey] ?? FULL_WINDOW);
      if (next.x[0] === 0 && next.x[1] === 1 && next.y[0] === 0 && next.y[1] === 1) {
        if (!current[zoomKey]) return current;
        const remaining = { ...current };
        delete remaining[zoomKey];
        return remaining;
      }
      return { ...current, [zoomKey]: next };
    });
  }, [setWindows, zoomKey]);
  const changeSelection = useCallback((next: ReadonlySet<string> | "used" | null) => {
    setSelection(next);
    setWindows({});
  }, [setSelection, setWindows]);
  const selectUsed = useCallback(() => changeSelection("used"), [changeSelection]);

  const available = useMemo(() => chartModels(bench.models, index, mode, metric, log), [bench.models, index, mode, metric, log]);
  const unreleased = useMemo(() => unreleasedModelIds(available, releaseCutoff), [available, releaseCutoff]);
  const models = useMemo(() => selected ? available.filter((model) => selected.has(model.family)) : available, [available, selected]);
  const data = useMemo(() => makePlot(models, placements, usageFamilies, index, mode, metric, log), [models, placements, usageFamilies, index, mode, metric, log]);
  const frontier = useMemo(() => showFrontier ? plotFrontier(data.points, index, mode) : [], [data.points, index, mode, showFrontier]);
  const frontierFamilies = useMemo(() => {
    const all = makePlot(available, [], usageFamilies, index, mode, metric, log);
    return new Set(plotFrontier(all.points, index, mode).map((p) => p.model.family));
  }, [available, usageFamilies, index, mode, metric, log]);
  const matches = useMemo(() => {
    const match = modelSearch(deferredHighlight);
    return match ? new Set(models.filter((m) => match(`${m.family_name} ${m.name}`)).map((m) => m.id)) : null;
  }, [models, deferredHighlight]);

  const isDate = mode === "date";
  const title = isDate ? "Performance by release date" : "Price and performance";
  const yTitle = isDate && metric === "cost" ? "AA cost per task (USD)" : isDate && metric === "score-per-cost" ? `${label} per USD` : label;
  const frontierLabel = isDate ? "Record line" : "Pareto line";
  const empty = !available.length ? "No models have data for these axes"
    : selected?.size === 0 ? "Select models to compare them"
    : selection === "used" ? "No used models have data for these axes" : "No selected models have data for these axes";

  return (
    <Panel
      title={<><Button size="icon-xs" variant="ghost" aria-label="Model sidebar" aria-expanded={sidebar} aria-controls={sidebarId} onClick={() => setSidebar(!sidebar)}><PanelLeft /></Button><ScatterChart aria-hidden="true" className="size-3.5 text-muted-foreground" />{title}</>}
      note="Bubble area shows your spend"
      actions={actions}
      className={cn("h-full min-h-[460px] shrink-0", sidebar && "max-lg:min-h-[590px]")}
      bodyClassName="pb-2"
      footer={
        <>
          {source} AA cost per task comes from the Intelligence Index evaluation. Your spend splits by effort and request count.
          {data.total > 0 && data.unplotted > 0.005 && <> Outside this plot: {money(data.unplotted)} of {money(data.total)} ({percent(data.unplotted / data.total * 100, 0)}).</>}
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div id={sidebarId} hidden={!sidebar} className="min-h-0 shrink-0 max-lg:h-44 lg:w-60 xl:w-64">
          <BenchmarkModelPicker models={available} index={index} selected={selected} onSelect={changeSelection} usedOnly={selection === "used"} onSelectUsed={selectUsed} frontierFamilies={frontierFamilies} frontierLabel={isDate ? "Records" : "Frontier"} unreleased={unreleased} />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b pb-2">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Compare</span>
              <ToggleGroup type="single" size="sm" variant="outline" value={mode} onValueChange={(v) => v && setMode(v as PlotMode)} aria-label="Compare">
                <ToggleGroupItem value="cost" className="h-7 px-2 text-xs">Cost</ToggleGroupItem>
                <ToggleGroupItem value="date" className="h-7 px-2 text-xs">Release date</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Benchmark</span>{picker}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Y axis</span>
              <Select value={isDate ? metric : "score"} onValueChange={(v) => setMetric(v as PlotMetric)} disabled={!isDate}>
                <SelectTrigger size="sm" aria-label="Y axis" className="h-7 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="score">Score</SelectItem>
                  <SelectItem value="score-per-cost">Score per cost</SelectItem>
                  <SelectItem value="cost">Cost</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Scale</span>
              <ToggleGroup type="single" size="sm" variant="outline" value={scale} disabled={isDate} onValueChange={(v) => v && setScale(v as Scale)} aria-label="Cost scale">
                <ToggleGroupItem value="linear" className="h-7 px-2 text-xs">Linear</ToggleGroupItem>
                <ToggleGroupItem value="log" className="h-7 px-2 text-xs">Log</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <Button size="xs" variant={!isDate && lowerRight ? "secondary" : "outline"} disabled={isDate} aria-pressed={!isDate && lowerRight} onClick={() => setLowerRight(!lowerRight)}>Lower cost on right</Button>
            <Button size="xs" variant={dragZoom ? "secondary" : "outline"} aria-pressed={dragZoom} title="Drag a rectangle in the plot. Press Escape to cancel." disabled={!models.length} onClick={() => setDragZoom(!dragZoom)}>Drag to zoom</Button>
            <Button size="xs" variant="outline" disabled={!zoom} onClick={() => changeZoom(() => FULL_WINDOW)}>Reset zoom</Button>
            <Button size="xs" variant={showFrontier ? "secondary" : "outline"} aria-pressed={showFrontier} onClick={() => setShowFrontier(!showFrontier)}>{frontierLabel}</Button>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 pt-2 text-xs text-muted-foreground">
            <label htmlFor={`${sidebarId}-highlight`}>Highlight</label>
            <Input id={`${sidebarId}-highlight`} type="search" placeholder="Find model names…" value={highlight} maxLength={128} spellCheck={false} autoComplete="off" onChange={(e) => setHighlight(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Escape") setHighlight("");
            }} className="h-7 min-w-24 flex-1 text-xs sm:max-w-64" />
            {matches && <span aria-live="polite">{matches.size} / {models.length} points</span>}
          </div>
          {models.length ? <BenchmarkPlot data={data} frontier={frontier} matches={matches} unreleased={unreleased} mode={mode} metric={metric} yTitle={yTitle} index={index} log={log} reverse={!isDate && lowerRight} dragZoom={dragZoom} view={zoom ?? FULL_WINDOW} onZoom={changeZoom} /> : <Empty label={empty} />}
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground">
            {models.length > 0 && <span>{data.families.length} families · {models.length} points{frontier.length > 0 && ` · ${frontier.length} ${isDate ? "records" : "frontier points"}`}</span>}
            {models.length > 0 && <span>Pinch or ⌘/Ctrl + scroll to zoom · Drag to pan after zoom</span>}
            <button type="button" className="ml-auto flex items-center gap-1 py-1 hover:text-foreground" onClick={onShowTables}>
              Model usage <ArrowDown aria-hidden="true" className="size-3" />
            </button>
          </div>
        </div>
      </div>
    </Panel>
  );
}
