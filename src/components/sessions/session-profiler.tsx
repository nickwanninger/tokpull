import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ModelIcon } from "@/components/provider-icon";
import { compact, count, money } from "@/lib/format";
import type { ProfilePoint } from "@/lib/transcript/profile";
import { hitLabel } from "./token-mix";

const metrics = {
  cost: "Request cost",
  prompt: "Prompt tokens",
  output: "Output tokens",
  cache: "Cache hit rate",
  tools: "Tool calls",
  failures: "Failed calls",
  resultSize: "Result characters",
  agents: "Subagent requests",
  agentCost: "Subagent cost",
};
type Metric = keyof typeof metrics;

function valueLabel(metric: Metric, value: number | null) {
  if (value === null) return "—";
  if (metric === "cache") return hitLabel(value);
  if (metric === "cost" || metric === "agentCost") return money(value);
  return count(value);
}

export function Profiler({ points, viewport, onJump }: {
  points: ProfilePoint[];
  onJump: (key: string) => void;
  viewport: RefObject<HTMLDivElement | null>;
}) {
  const [choice, setMetric] = useState<Metric>();
  const metric = choice ?? (points.some(p => p.cost !== null) ? "cost" : "prompt");
  const [selected, setSelected] = useState(0);
  const [hover, setHover] = useState<number>();
  const index = Math.min(hover ?? selected, points.length - 1);
  const point = points[index];
  const { peak, coverage, bars } = useMemo(() => {
    let peak = 0;
    let coverage = 0;
    for (const [i, p] of points.entries()) {
      if (p[metric] !== null) coverage++;
      if ((p[metric] ?? -1) > (points[peak][metric] ?? -1)) peak = i;
    }
    const max = metric === "cache" ? 1 : points[peak][metric] || 1;
    const bars = points.map((p, i) => (
      <g key={p.turn.key}>
        <rect x="0" y={i} width={p[metric] === null ? 2 : 95 * p[metric] / max}
          height=".85" fill={p[metric] === null ? "var(--border)" : "var(--series-1)"} />
        {p.compacted && <rect x="0" y={i} width="100" height=".5" fill="var(--warning)" />}
        {(p.failures > 0 || p.turn.error) && <rect x="96" y={i} width="4" height="1" fill="var(--destructive)" />}
      </g>
    ));
    return { peak, coverage, bars };
  }, [points, metric]);

  const skipScroll = useRef(false);
  useEffect(() => {
    const root = viewport.current;
    if (!root) return;
    const positions = new Map(points.map((p, i) => [p.turn.key, i]));
    let frame = 0;
    const track = () => {
      if (skipScroll.current) {
        skipScroll.current = false;
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const anchors = root.querySelectorAll<HTMLElement>("[data-turn]");
        const top = root.getBoundingClientRect().top + 50;
        let lo = 0;
        let hi = anchors.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (anchors[mid].getBoundingClientRect().top < top) lo = mid + 1;
          else hi = mid;
        }
        const anchor = anchors[Math.max(0, lo - 1)];
        if (anchor) setSelected(positions.get(anchor.dataset.turn!) ?? 0);
      });
    };
    track();
    root.addEventListener("scroll", track);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", track);
    };
  }, [points, viewport]);

  const jump = (i: number) => {
    skipScroll.current = true;
    setSelected(i);
    onJump(points[i].turn.key);
  };

  const at = (event: React.PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(points.length - 1, Math.floor((event.clientY - bounds.top) / bounds.height * points.length)));
  };
  const usage = point.turn.usage;
  return (
    <section className="flex min-h-80 flex-1 flex-col gap-2 border-t pt-3">
      <select aria-label="Profile metric" value={metric} onChange={e => setMetric(e.target.value as Metric)}
        className="w-full rounded-lg border bg-background px-2 py-1.5 font-medium">
        {Object.entries(metrics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{coverage} of {points.length} responses</span>
        {coverage > 0 && <button className="hover:text-foreground" onClick={() => jump(peak)}>Peak ↗</button>}
      </div>
      <svg viewBox={`0 0 100 ${points.length}`} preserveAspectRatio="none" role="slider" tabIndex={0}
        aria-label={metrics[metric]} aria-orientation="vertical" aria-valuemin={1} aria-valuemax={points.length}
        aria-valuenow={index + 1} aria-valuetext={`Response ${index + 1}, ${valueLabel(metric, point[metric])}`}
        onKeyDown={e => {
          const next = ({ ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: points.length - 1 } as Record<string, number>)[e.key];
          if (next == null) return;
          e.preventDefault();
          setHover(undefined);
          jump(Math.max(0, Math.min(points.length - 1, next)));
        }}
        onPointerMove={e => setHover(at(e))} onPointerLeave={() => setHover(undefined)}
        onPointerDown={e => jump(at(e))}
        style={{ maxHeight: Math.max(24, points.length * 10) }}
        className="min-h-6 w-full flex-1 cursor-crosshair rounded bg-muted">
        {bars}
        <line x1="0" x2="100" y1={index + .5} y2={index + .5} vectorEffect="non-scaling-stroke" stroke="var(--foreground)" strokeWidth="1.5" />
      </svg>
      <div className="space-y-1.5 tabular">
        <div className="flex justify-between font-medium">
          <span>Response {index + 1}</span>
          <span>{valueLabel(metric, point[metric])}</span>
        </div>
        <p className="flex items-center gap-1.5 truncate text-muted-foreground" title={point.turn.model}>
          {point.turn.model && <ModelIcon model={point.turn.model} className="size-3.5" fallback={false} />}
          <span className="truncate">{point.turn.model ?? "Assistant"}</span>
        </p>
        <p>{point.cost === null ? "Cost unavailable" : `${money(point.cost)} ${usage?.cost == null ? "estimated" : "recorded"}`}</p>
        {usage && <p>{compact(point.prompt)} prompt · {compact(usage.output)} out · {hitLabel(point.cache)} hit</p>}
        {usage && <p>{compact(usage.cache_read)} read · {compact(usage.cache_write)} written to cache</p>}
        <p>{point.tools} calls · {compact(point.resultSize)} result characters</p>
        {point.agents > 0 && <p>{point.agents} subagent responses · {valueLabel("agentCost", point.agentCost)} {point.agentCost !== null && "estimated"}</p>}
        {point.compacted && <p className="text-warning">After compaction</p>}
        {(point.failures > 0 || point.turn.error) && <p className="text-destructive">{point.turn.error ?? `${point.failures} failed calls`}</p>}
      </div>
    </section>
  );
}
