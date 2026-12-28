import { hierarchy, partition, type HierarchyRectangularNode } from "d3-hierarchy";
import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { useViewState } from "@/hooks/use-view-state";
import type { Dataset } from "@/lib/aggregate";
import { compact, count, money } from "@/lib/format";
import { topEntry, type TreeNode } from "@/lib/projects";
import { useSize } from "@/hooks/use-size";
import { useFloatingTip } from "@/components/dashboard/floating-tip";
import type { Metric, Selection } from "./types";
import { metricOf } from "./types";

type Rect = HierarchyRectangularNode<TreeNode>;

/** Icicle: depth runs left to right, height shows the metric. Click to zoom and select. */
export function ProjectIcicle({
  ds,
  tree,
  metric,
  onSelect,
}: {
  ds: Dataset;
  tree: TreeNode;
  metric: Metric;
  onSelect: (s: Selection | null) => void;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const [focusId, setFocusId] = useViewState("projects.tree.focusId", "root");
  const tip = useFloatingTip();
  const root = useMemo(() => {
    const h = hierarchy(tree, (n) => n.children)
      .sum((n) => (n.project ? Math.max(0, metricOf(n.project, metric)) : 0))
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    return partition<TreeNode>().size([1, 1])(h);
  }, [tree, metric]);
  const focus = root.descendants().find((n) => n.data.id === focusId) ?? root;
  // The root column adds nothing; start at its children.
  const skip = focus === root ? 1 : 0;
  const nodes = focus.descendants().filter((n) => n.depth >= focus.depth + skip && ((n.x1 - n.x0) / (focus.x1 - focus.x0)) * height >= 1);
  const levels = Math.max(1, Math.min(5, (root.height ?? 1) - focus.depth + 1 - skip));
  const col = width / levels;
  const y = (v: number) => ((v - focus.x0) / (focus.x1 - focus.x0)) * height;
  const format = metric === "spend" ? money : metric === "tokens" ? compact : count;
  const color = (n: Rect) =>
    n.data.kind === "root"
      ? "var(--muted)"
      : n.data.kind === "host"
        ? ds.hostColor(n.data.host)
        : n.data.project
          ? ds.harnessColor(topEntry(n.data.project.harnesses))
          : "var(--seq-1)";
  const select = (n: Rect) => {
    const d = (n === focus && n.parent ? n.parent : n).data;
    setFocusId(d.id);
    onSelect(d.kind === "root" ? null : d.kind === "host" ? { kind: "host", host: d.host } : d.project && !d.children.length ? { kind: "project", key: d.project.key } : { kind: "folder", host: d.host, path: d.path });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <nav className="flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground">
        {focus.ancestors().reverse().map((n, i) => (
          <span key={n.data.id} className="flex items-center gap-0.5">
            {i > 0 && <ChevronRight className="size-3" />}
            <button type="button" className="rounded px-1 font-mono hover:bg-muted hover:text-foreground" onClick={() => select(n)}>
              {n.data.name}
            </button>
          </span>
        ))}
      </nav>
      <div ref={ref} className="relative h-[420px] w-full lg:h-auto lg:min-h-0 lg:flex-1">
        {width > 0 && height > 0 && (
          <svg width={width} height={height} className="absolute inset-0 block">
            {nodes.map((n) => {
              const x = (n.depth - focus.depth - skip) * col;
              if (x >= width) return null;
              const top = y(n.x0);
              const h = y(n.x1) - top;
              return (
                <g
                  key={n.data.id}
                  transform={`translate(${x},${top})`}
                  className="cursor-pointer"
                  onClick={() => select(n)}
                  onMouseMove={(e) =>
                    tip.show(e, {
                      title: n.data.project?.path ?? (n.data.path || n.data.name),
                      rows: [
                        { label: metric, value: format(n.value ?? 0) },
                        { label: "Share", value: `${(((n.value ?? 0) / (root.value || 1)) * 100).toFixed(1)}%` },
                        ...(n.data.project ? [{ label: "Sessions", value: count(n.data.project.sessions.length) }] : []),
                      ],
                    })
                  }
                  onMouseLeave={tip.hide}
                >
                  <rect width={Math.max(0, col - 1)} height={Math.max(0, h - 1)} fill={color(n)} fillOpacity={n.data.project ? 0.85 : 0.55} rx={2} />
                  {h > 14 && col > 40 && (
                    <text x={6} y={Math.min(h / 2, 14) + 4} className="fill-foreground text-[11px]" style={{ pointerEvents: "none" }}>
                      <tspan className="font-mono">{truncate(n.data.name, Math.floor((col - 12) / 6.5))}</tspan>
                      {h > 30 && (
                        <tspan x={6} dy={14} className="fill-muted-foreground text-[10px]">
                          {format(n.value ?? 0)}
                        </tspan>
                      )}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      {tip.node}
    </div>
  );
}

const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s);
