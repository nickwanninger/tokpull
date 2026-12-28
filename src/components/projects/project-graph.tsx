import { useEffect, useMemo, useRef } from "react";
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from "react-force-graph-2d";
import type { Dataset } from "@/lib/aggregate";
import { type Project, topEntry, type TreeNode } from "@/lib/projects";
import { compact, money } from "@/lib/format";
import { cssColor, useDarkClass } from "@/hooks/use-theme";
import { useSize } from "@/hooks/use-size";
import type { Metric, Selection } from "./types";
import { metricOf, sameSelection } from "./types";

interface GNode {
  id: string;
  kind: "host" | "folder" | "project" | "model";
  label: string;
  value: number;
  color: string;
  selection: Selection;
  project?: Project;
}

/** Obsidian-style force graph: hosts → folders → projects, optionally → models. */
export function ProjectGraph({
  ds,
  tree,
  projects,
  metric,
  showModels,
  selected,
  onSelect,
}: {
  ds: Dataset;
  tree: TreeNode;
  projects: Project[];
  metric: Metric;
  showModels: boolean;
  selected: Selection | null;
  onSelect: (s: Selection | null) => void;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const graph = useRef<ForceGraphMethods<NodeObject<GNode>, LinkObject<GNode>>>(undefined);
  const dark = useDarkClass();

  const data = useMemo(() => {
    const nodes: GNode[] = [];
    const links: { source: string; target: string }[] = [];
    const visit = (n: TreeNode, parent: string | null): number => {
      let own = n.project ? metricOf(n.project, metric) : 0;
      const id = n.id;
      const node: GNode | null =
        n.kind === "root"
          ? null
          : {
              id,
              kind: n.kind === "host" ? "host" : n.project ? "project" : "folder",
              label: n.name,
              value: 0,
              color:
                n.kind === "host"
                  ? ds.hostColor(n.host)
                  : n.project
                    ? ds.harnessColor(topEntry(n.project.harnesses))
                    : "var(--muted-foreground)",
              selection: n.kind === "host" ? { kind: "host", host: n.host } : n.project ? { kind: "project", key: n.project.key } : { kind: "folder", host: n.host, path: n.path },
              project: n.project,
            };
      if (node) {
        nodes.push(node);
        if (parent) links.push({ source: parent, target: id });
      }
      for (const c of n.children) own += visit(c, node ? id : null);
      if (node) node.value = own;
      return own;
    };
    visit(tree, null);
    if (showModels) {
      const models = new Map<string, number>();
      for (const p of projects)
        for (const [m, v] of p.models) {
          models.set(m, (models.get(m) ?? 0) + (metric === "spend" ? v : metricOf(p, metric) / p.models.size));
          links.push({ source: projectId(p, tree), target: `m:${m}` });
        }
      for (const [m, v] of models)
        nodes.push({ id: `m:${m}`, kind: "model", label: m, value: v, color: ds.modelColor(m), selection: { kind: "model", model: m } });
    }
    return { nodes, links };
  }, [ds, tree, projects, metric, showModels]);

  // Fit once per new layout, not each time the simulation comes to rest:
  // a drag restarts the simulation, and a refit after it would undo the user's zoom.
  const fitted = useRef(false);
  useEffect(() => {
    fitted.current = false;
  }, [data]);
  // A size change (window resize, full view) fits the current layout once.
  useEffect(() => {
    if (fitted.current) graph.current?.zoomToFit(300, 40);
  }, [width, height]);
  const max = Math.max(1e-9, ...data.nodes.map((n) => n.value));
  const radius = (n: GNode) => (n.kind === "folder" ? 2 : 3) + Math.sqrt(Math.max(0, n.value) / max) * (n.kind === "host" ? 22 : 16);
  const colors = useMemo(() => {
    const cache = new Map<string, string>();
    return (c: string) => cache.get(c) ?? cache.set(c, cssColor(c)).get(c)!;
    // Re-resolve CSS variables when the theme changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dark]);
  const fg = colors("var(--foreground)");
  const muted = colors("var(--muted-foreground)");
  const edge = colors("var(--border)");

  return (
    <div ref={ref} className="relative h-full min-h-[28rem] w-full overflow-hidden">
      {width > 0 && (
        <ForceGraph2D<GNode>
          ref={graph}
          width={width}
          height={Math.max(height, 448)}
          graphData={data}
          backgroundColor="rgba(0,0,0,0)"
          nodeRelSize={1}
          nodeVal={(n) => radius(n) ** 2}
          linkColor={() => edge}
          linkWidth={1}
          cooldownTicks={150}
          d3VelocityDecay={0.35}
          onEngineStop={() => {
            if (fitted.current) return;
            fitted.current = true;
            graph.current?.zoomToFit(300, 40);
          }}
          onNodeClick={(n) => onSelect(sameSelection(selected, n.selection) ? null : n.selection)}
          onBackgroundClick={() => onSelect(null)}
          nodeLabel={(n) =>
            `<div style="font:12px system-ui;padding:2px 4px">${escape(n.project?.path ?? n.label)}<br/>${
              metric === "spend" ? money(n.value) : compact(n.value)
            } ${metric}</div>`
          }
          nodeCanvasObject={(n, ctx, scale) => {
            const r = radius(n);
            const active = sameSelection(selected, n.selection);
            ctx.beginPath();
            if (n.kind === "model") ctx.rect(n.x! - r, n.y! - r, r * 2, r * 2);
            else ctx.arc(n.x!, n.y!, r, 0, 2 * Math.PI);
            ctx.fillStyle = colors(n.color);
            ctx.globalAlpha = n.kind === "folder" ? 0.6 : 0.9;
            ctx.fill();
            ctx.globalAlpha = 1;
            if (active) {
              ctx.lineWidth = 2 / scale;
              ctx.strokeStyle = fg;
              ctx.stroke();
            }
            const show = n.kind === "host" || active || (n.kind !== "folder" && r * scale > 7) || scale > 2.5;
            if (show) {
              const size = (n.kind === "host" ? 13 : 11) / scale;
              ctx.font = `${n.kind === "host" ? 600 : 400} ${size}px ui-sans-serif, system-ui`;
              ctx.textAlign = "center";
              ctx.textBaseline = "top";
              ctx.fillStyle = n.kind === "host" || active ? fg : muted;
              ctx.fillText(n.label, n.x!, n.y! + r + 2 / scale);
            }
          }}
          nodePointerAreaPaint={(n, color, ctx) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(n.x!, n.y!, Math.max(radius(n), 4), 0, 2 * Math.PI);
            ctx.fill();
          }}
        />
      )}
    </div>
  );
}

function projectId(p: Project, tree: TreeNode): string {
  const stack = [tree];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.project === p) return n.id;
    stack.push(...n.children);
  }
  return "";
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
