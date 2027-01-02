import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CreatorIcon, ModelIcon } from "@/components/provider-icon";
import {
  DAY, fitRange, fromRange, FULL_WINDOW, intoRange, linearTicks, plotDomains, segmentDistance, zoomRange,
  type makePlot, type PlotMetric, type PlotMode, type PlotPoint, type PlotWindow, type Position, type Range,
} from "@/lib/benchmark-plot";
import { labColor } from "@/lib/colors";
import { money } from "@/lib/format";
import "./benchmark-plot.css";

type ScreenPoint = Position & { point: PlotPoint };
type Bounds = { left: number; right: number; top: number; bottom: number };
type Segment = [ScreenPoint, ScreenPoint];
type ChangeZoom = (update: (view: PlotWindow) => PlotWindow) => void;

interface Scene {
  bounds: Bounds;
  width: number;
  height: number;
  visible: ScreenPoint[];
  byPoint: Map<PlotPoint, ScreenPoint>;
  byId: Map<string, ScreenPoint>;
  segments: Segment[];
  x: (v: number) => number;
  y: (v: number) => number;
  xValue: (px: number) => number;
  yValue: (py: number) => number;
  xRange: Range;
  yRange: Range;
  rail: boolean;
}

const axisNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });
const axisMonth = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const axisDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const exactDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const axisCost = (value: number) => value === 0 ? "$0" : `$${axisNumber.format(value)}`;
const within = ({ x, y }: Position, b: Bounds) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
const path = (points: ScreenPoint[]) => points.map(({ x, y }, i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`).join(" ");
const span = ([low, high]: Range) => high - low;

function showRange(full: Range, view: Range): Range {
  return [intoRange(full, view[0]), intoRange(full, view[1])];
}

function makeScene(data: ReturnType<typeof makePlot>, full: PlotWindow, view: PlotWindow, width: number, height: number, reverse: boolean, log: boolean, hasFrontier: boolean): Scene {
  const rail = hasFrontier && width >= 620;
  const gutter = rail ? Math.min(210, width * 0.28) : 46;
  const bounds = { left: width < 450 ? 62 : 74, right: width - gutter, top: 36, bottom: height - 51 };
  const { left, right, top, bottom } = bounds;
  const xRange = showRange(full.x, view.x);
  const yRange = showRange(full.y, view.y);
  const px = (unit: number) => left + (reverse ? 1 - unit : unit) * (right - left);
  const x = (value: number) => px(fromRange(xRange, log ? Math.log(value) : value));
  const y = (value: number) => bottom - fromRange(yRange, value) * (bottom - top);
  const xValue = (pixel: number) => {
    const unit = (pixel - left) / (right - left);
    const value = intoRange(xRange, reverse ? 1 - unit : unit);
    return log ? Math.exp(value) : value;
  };
  const yValue = (pixel: number) => intoRange(yRange, (bottom - pixel) / (bottom - top));
  const byPoint = new Map(data.points.map((point) => [point, { x: x(point.x), y: y(point.y), point }]));
  const visible = [...byPoint.values()].filter((p) => within(p, bounds));
  const byId = new Map(visible.map((p) => [p.point.model.id, p]));
  const segments: Segment[] = [];
  for (const family of data.families) {
    const line = family.line.map((point) => byPoint.get(point)!);
    for (let i = 1; i < line.length; i++) segments.push([line[i - 1], line[i]]);
  }
  return { bounds, width, height, visible, byPoint, byId, segments, x, y, xValue, yValue, xRange, yRange, rail };
}

function xTicks(scene: Scene, mode: PlotMode, log: boolean) {
  const { bounds, xRange } = scene;
  const count = Math.max(2, Math.floor((bounds.right - bounds.left) / 93));
  if (mode === "date") {
    const [low, high] = xRange;
    const dates = [];
    if (span(xRange) > 120 * DAY) {
      const months = Math.ceil(span(xRange) / (30 * DAY * count));
      const step = [1, 2, 3, 6, 12].find((size) => size >= months) ?? months;
      const first = new Date(low);
      first.setUTCDate(1);
      first.setUTCHours(0, 0, 0, 0);
      if (+first < low) first.setUTCMonth(first.getUTCMonth() + 1);
      for (let date = +first; date <= high; date = first.setUTCMonth(first.getUTCMonth() + step)) dates.push(date);
    } else {
      const step = Math.max(1, Math.ceil(span(xRange) / (DAY * count))) * DAY;
      for (let value = Math.ceil(low / step) * step; value <= high; value += step) dates.push(value);
    }
    return dates.length ? dates : [intoRange(xRange, 0.5)];
  }
  if (!log) return linearTicks(xRange, count);
  const [low, high] = xRange.map(Math.exp);
  const candidates = [];
  for (let power = Math.floor(Math.log10(low)); power <= Math.floor(Math.log10(high)); power++) {
    for (const multiple of [1, 2, 5]) {
      const value = multiple * 10 ** power;
      if (value >= low && value <= high) candidates.push(value);
    }
  }
  if (candidates.length < 2) return linearTicks([low, high], count);
  const spaced: number[] = [];
  for (const value of candidates) {
    if (!spaced.length || Math.abs(scene.x(value) - scene.x(spaced.at(-1)!)) >= 78) spaced.push(value);
  }
  return spaced;
}

function highestByFamily(points: ScreenPoint[]) {
  const best = new Map<string, ScreenPoint>();
  for (const item of points) {
    const key = item.point.model.family;
    const prior = best.get(key);
    if (!prior || item.point.y > prior.point.y || (item.point.y === prior.point.y && item.point.x < prior.point.x)) best.set(key, item);
  }
  return [...best.values()];
}

function shorten(text: string, width: number) {
  const limit = Math.max(2, Math.floor(width / 6.2));
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
}

function labelsFor(scene: Scene, frontier: PlotPoint[], mode: PlotMode) {
  const { bounds: b, visible, width } = scene;
  const onFrontier = new Set(frontier);
  const holders = visible.filter((item) => onFrontier.has(item.point));
  const ranked = (mode === "cost" ? highestByFamily(holders) : holders).sort((a, b) => a.y - b.y || a.point.model.name.localeCompare(b.point.model.name));
  const gap = 23;
  const side = scene.rail ? ranked.slice(0, Math.max(0, 1 + Math.floor((b.bottom - b.top - 16) / gap))) : [];
  const sideYs: number[] = [];
  for (const [i, item] of side.entries()) sideYs.push(Math.max(b.top + 8, item.y, i ? sideYs[i - 1] + gap : 0));
  for (let i = sideYs.length - 1; i >= 0; i--) {
    sideYs[i] = Math.min(sideYs[i], i === sideYs.length - 1 ? b.bottom - 8 : sideYs[i + 1] - gap);
  }
  const sideKeys = new Set(side.map((item) => mode === "cost" ? item.point.model.family : item.point.model.id));
  const candidates = [...new Set([...ranked.slice(side.length), ...highestByFamily(visible)])].filter((item) => !sideKeys.has(mode === "cost" ? item.point.model.family : item.point.model.id));
  const nearby: { item: ScreenPoint; text: string; x: number; y: number; anchor: "start" | "end" }[] = [];
  const occupied: Bounds[] = [];
  const overlaps = (a: Bounds, c: Bounds) => a.left < c.right + 3 && a.right > c.left - 3 && a.top < c.bottom + 2 && a.bottom > c.top - 2;
  const marks = visible.map(({ x, y, point }) => ({ left: x - point.radius, right: x + point.radius, top: y - point.radius, bottom: y + point.radius }));
  for (const item of candidates) {
    const text = shorten(item.point.model.family_name, Math.min(165, (b.right - b.left) * 0.65));
    const length = text.length * 6.2;
    for (const [side, vertical] of [[1, -1], [-1, -1], [1, 1], [-1, 1]]) {
      const offset = item.point.radius + 5;
      const x = item.x + side * offset;
      const y = item.y + (vertical < 0 ? -offset : offset + 7);
      const box = { left: side > 0 ? x : x - length, right: side > 0 ? x + length : x, top: y - 10, bottom: y + 2 };
      if (box.left < b.left || box.right > b.right || box.top < b.top || box.bottom > b.bottom) continue;
      if (occupied.some((other) => overlaps(box, other)) || marks.some((mark) => overlaps(box, mark))) continue;
      occupied.push(box);
      nearby.push({ item, text, x, y, anchor: side > 0 ? "start" : "end" });
      break;
    }
  }
  return {
    nearby,
    side: side.map((item, i) => ({
      item, y: sideYs[i], x: b.right + 20,
      text: shorten(mode === "date" ? item.point.model.name : item.point.model.family_name, width - b.right - 27),
    })),
  };
}

function PlotLabel({ item, x, y, anchor = "start", text, leader, searchDim, releaseDim }: {
  item: ScreenPoint;
  x: number;
  y: number;
  anchor?: "start" | "end";
  text: string;
  leader?: string;
  searchDim: boolean;
  releaseDim: boolean;
}) {
  const model = item.point.model;
  const color = labColor(model.creator);
  const labelWidth = text.length * 6.2 + 8;
  return (
    <g data-family={model.family} data-search-dim={searchDim || undefined} data-release-dim={releaseDim || undefined} data-point={model.id} tabIndex={0} aria-label={model.name} role="img" className="benchmark-label">
      {leader && <path d={leader} fill="none" stroke={color} className="benchmark-leader" />}
      <rect x={anchor === "end" ? x - labelWidth + 4 : x - 4} y={y - 11} width={labelWidth} height={15} rx={4} fill="var(--background)" stroke={color} />
      <text x={x} y={y} textAnchor={anchor} fill={color}>{text}</text>
    </g>
  );
}

export const BenchmarkPlot = memo(function BenchmarkPlot({ data, frontier, matches, unreleased, mode, metric, yTitle, index, log, reverse, dragZoom, view, onZoom }: {
  data: ReturnType<typeof makePlot>;
  frontier: PlotPoint[];
  matches: ReadonlySet<string> | null;
  unreleased: ReadonlySet<string>;
  mode: PlotMode;
  metric: PlotMetric;
  yTitle: string;
  index: string;
  log: boolean;
  reverse: boolean;
  dragZoom: boolean;
  view: PlotWindow;
  onZoom: ChangeZoom;
}) {
  const container = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const clip = useId();
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = container.current!;
    const resize = () => setSize((size) => {
      const { clientWidth: width, clientHeight: height } = element;
      return size.width === width && size.height === height ? size : { width, height };
    });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const domains = useMemo(() => plotDomains(data.points, mode, log), [data.points, mode, log]);
  const scene = useMemo(() => width >= 160 && height >= 130
    ? makeScene(data, domains, view, width, height, reverse, log, frontier.length > 0)
    : null, [data, domains, view, width, height, reverse, log, frontier.length]);
  const labels = useMemo(() => scene && labelsFor(scene, frontier, mode), [scene, frontier, mode]);
  const holders = useMemo(() => new Set(frontier), [frontier]);
  const spendPoints = useMemo(() => data.points.filter((point) => point.spend > 0).sort((a, b) => b.spend - a.spend), [data.points]);
  const date = mode === "date";
  const yMoney = date && metric === "cost";
  const formatX = date ? exactDate.format : axisCost;
  const tickX = date && scene ? (span(scene.xRange) > 120 * DAY ? axisMonth.format : axisDay.format) : axisCost;
  const formatY = yMoney ? axisCost : axisNumber.format;
  const xTitle = date ? "Release date" : `AA cost per task (USD${log ? ", log scale" : ""})`;
  const b = scene?.bounds;
  const searchDim = (point: PlotPoint) => !!matches && !matches.has(point.model.id);
  const releaseDim = (point: PlotPoint) => unreleased.has(point.model.id);
  const dot = (point: PlotPoint) => {
    const p = scene!.byPoint.get(point)!;
    const { model, spend, radius } = point;
    const holder = holders.has(point);
    const color = labColor(model.creator);
    const isVisible = scene!.byId.has(model.id);
    return (
      <g key={model.id} data-family={model.family} data-search-dim={searchDim(point) || undefined} data-release-dim={releaseDim(point) || undefined} opacity={data.usedFamilies.has(model.family) || holder ? undefined : 0.68}>
        {holder && <circle cx={p.x} cy={p.y} r={radius + 2} fill="none" stroke={color} strokeWidth={1} pointerEvents="none" />}
        <circle cx={p.x} cy={p.y} r={radius} fill={color} fillOpacity={spend > 0 ? 0.68 : 0.95} stroke="var(--background)" strokeWidth={1.25}
          tabIndex={isVisible ? 0 : undefined} aria-hidden={!isVisible || undefined} role="img"
          aria-label={`${model.name}, ${yTitle} ${formatY(point.y)}, ${xTitle} ${formatX(point.x)}`} data-point={model.id} className="benchmark-dot" />
      </g>
    );
  };

  return (
    <div ref={container} className="relative min-h-40 flex-1">
      {scene && b && labels && (
        <>
          <svg ref={svg} width={width} height={height} className="benchmark-svg absolute inset-0 block" data-zoom-mode={dragZoom || undefined}
            data-zoomed={view !== FULL_WINDOW || undefined} aria-label={`${yTitle} by ${xTitle}`} role="group">
            <defs><clipPath id={clip}><rect x={b.left} y={b.top} width={b.right - b.left} height={b.bottom - b.top} /></clipPath></defs>
            <g fill="var(--muted-foreground)" fontSize={11} aria-hidden="true" pointerEvents="none">
              {linearTicks(scene.yRange, Math.max(2, Math.floor((b.bottom - b.top) / 73))).map((value) => (
                <g key={value}>
                  <line x1={b.left} x2={b.right} y1={scene.y(value)} y2={scene.y(value)} stroke="var(--grid)" strokeDasharray="2 5" />
                  <text x={b.left - 9} y={scene.y(value) + 4} textAnchor="end">{formatY(value)}</text>
                </g>
              ))}
              <line x1={b.left} x2={b.right} y1={b.bottom} y2={b.bottom} stroke="var(--border)" />
              {xTicks(scene, mode, log).map((value) => (
                <g key={value} transform={`translate(${scene.x(value)} ${b.bottom})`}>
                  <line y2={5} stroke="var(--muted-foreground)" />
                  <text y={20} textAnchor="middle">{tickX(value)}</text>
                </g>
              ))}
              <text x={b.left} y={21} fontSize={12}>{yTitle}</text>
              <text x={(b.left + b.right) / 2} y={height - 8} textAnchor="middle" fontSize={12}>{xTitle}</text>
              {!date && width >= 400 && <text x={reverse ? b.right - 4 : b.left + 4} y={b.top + 13} textAnchor={reverse ? "end" : "start"} fontStyle="italic">{reverse ? "Most efficient ↗" : "↖ Most efficient"}</text>}
            </g>
            <rect x={b.left} y={b.top} width={b.right - b.left} height={b.bottom - b.top} fill="transparent" />
            <g clipPath={`url(#${clip})`}>
              {data.families.filter((family) => family.line.length > 1).map((family) => (
                <path key={family.id} data-family={family.id} data-search-dim={!!matches && family.line.every(searchDim) || undefined}
                  data-release-dim={family.line.every(releaseDim) || undefined}
                  className="benchmark-family-line" d={path(family.line.map((p) => scene.byPoint.get(p)!))} fill="none" stroke={family.color}
                  strokeWidth={1.75} strokeOpacity={family.used ? 0.9 : 0.38} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
              ))}
              {frontier.length > 1 && <path className="benchmark-frontier" data-search-dim={!!matches || undefined}
                d={path(frontier.map((p) => scene.byPoint.get(p)!))} fill="none" stroke="var(--muted-foreground)" strokeWidth={1.75} strokeDasharray="5 4" pointerEvents="none" />}
              {data.families.flatMap((family) => family.points.filter((point) => point.spend === 0).map(dot))}
              {spendPoints.map(dot)}
            </g>
            {labels.nearby.map(({ item, ...label }) => (
              <PlotLabel key={item.point.model.id} item={item} searchDim={searchDim(item.point)} releaseDim={releaseDim(item.point)} {...label} />
            ))}
            {labels.side.map(({ item, text, x, y }) => (
              <PlotLabel key={item.point.model.id} item={item} searchDim={searchDim(item.point)} releaseDim={releaseDim(item.point)} text={text} x={x} y={y + 4}
                leader={`M ${item.x + item.point.radius} ${item.y} L ${b.right + 9} ${y} H ${x - 6}`} />
            ))}
          </svg>
          <PlotInteraction key={`${mode}:${metric}:${index}:${log}:${reverse}`} svg={svg} scene={scene} view={view} onZoom={onZoom} reverse={reverse} dragZoom={dragZoom}
            formatX={formatX} formatY={formatY} index={index} />
        </>
      )}
    </div>
  );
});

interface Guide extends Position {
  hit?: ScreenPoint;
}

function hitTest(position: Position, scene: Scene): ScreenPoint | undefined {
  let hit: ScreenPoint | undefined;
  let distance = Infinity;
  for (const item of scene.visible) {
    const square = (item.x - position.x) ** 2 + (item.y - position.y) ** 2;
    if (square <= Math.max(10, item.point.radius) ** 2 && (square < distance || (square === distance && item.point.spend > (hit?.point.spend ?? 0)))) {
      distance = square;
      hit = item;
    }
  }
  if (hit) return hit;
  distance = 7 ** 2;
  for (const [a, b] of scene.segments) {
    const square = segmentDistance(position, a, b);
    if (square >= distance) continue;
    const aInside = within(a, scene.bounds);
    const bInside = within(b, scene.bounds);
    if (!aInside && !bInside) continue;
    const bCloser = Math.hypot(position.x - b.x, position.y - b.y) < Math.hypot(position.x - a.x, position.y - a.y);
    distance = square;
    hit = bInside && (!aInside || bCloser) ? b : a;
  }
  return hit;
}

function region(a: Position, b: Position): Bounds {
  return { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) };
}

function PlotInteraction({ svg, scene, view, onZoom, reverse, dragZoom, formatX, formatY, index }: {
  svg: RefObject<SVGSVGElement | null>;
  scene: Scene;
  view: PlotWindow;
  onZoom: ChangeZoom;
  reverse: boolean;
  dragZoom: boolean;
  formatX: (value: number) => string;
  formatY: (value: number) => string;
  index: string;
}) {
  const [guide, setGuide] = useState<Guide | null>(null);
  const [box, setBox] = useState<Bounds | null>(null);
  const latest = useRef({ scene, view, onZoom, reverse, dragZoom });

  useLayoutEffect(() => {
    latest.current = { scene, view, onZoom, reverse, dragZoom };
  }, [scene, view, onZoom, reverse, dragZoom]);

  const hit = guide?.hit ? scene.byId.get(guide.hit.point.model.id) : undefined;
  const focusedFamily = hit?.point.model.family;
  useLayoutEffect(() => {
    const element = svg.current;
    if (!element || focusedFamily === undefined) return;
    element.setAttribute("data-family-focus", "");
    const items = element.querySelectorAll(`[data-family="${CSS.escape(focusedFamily)}"]`);
    for (const node of items) node.setAttribute("data-active-family", "");
    return () => {
      element.removeAttribute("data-family-focus");
      for (const node of items) node.removeAttribute("data-active-family");
    };
  }, [svg, focusedFamily, scene]);

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    let drag: { id: number; start: Position; view: PlotWindow; scene: Scene; box: boolean } | null = null;
    let frame = 0;
    let pendingPointer: PointerEvent | null = null;
    let updates: ((view: PlotWindow) => PlotWindow)[] = [];
    let gestureScale: number | null = null;

    const local = (e: { clientX: number; clientY: number }) => {
      const rect = element.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const fractions = (p: Position, b: Bounds) => ({
      x: (latest.current.reverse ? b.right - p.x : p.x - b.left) / (b.right - b.left),
      y: (b.bottom - p.y) / (b.bottom - b.top),
    });
    const show = (p: Position, hit?: ScreenPoint) => {
      setGuide(hit ? { x: hit.x, y: hit.y, hit } : p);
    };
    const fromTarget = (target: EventTarget | null) => {
      const label = target instanceof Element ? target.closest("[data-point]") : null;
      return label ? latest.current.scene.byId.get(label.getAttribute("data-point")!) : undefined;
    };
    const clear = () => {
      pendingPointer = null;
      setGuide(null);
    };
    const clamp = (p: Position, b: Bounds) => ({
      x: Math.max(b.left, Math.min(b.right, p.x)),
      y: Math.max(b.top, Math.min(b.bottom, p.y)),
    });

    const flush = () => {
      frame = 0;
      if (updates.length) {
        const queue = updates;
        updates = [];
        latest.current.onZoom((previous) => queue.reduce((value, update) => update(value), previous));
      }
      const event = pendingPointer;
      pendingPointer = null;
      if (!event) return;
      const p = local(event);
      if (drag && event.pointerId === drag.id) {
        const b = drag.scene.bounds;
        if (drag.box) {
          setBox(region(drag.start, clamp(p, b)));
        } else {
          const start = fractions(drag.start, b);
          const end = fractions(p, b);
          const { x, y } = drag.view;
          latest.current.onZoom(() => ({
            x: fitRange(x[0] + (start.x - end.x) * span(x), span(x)),
            y: fitRange(y[0] + (start.y - end.y) * span(y), span(y)),
          }));
        }
        return;
      }
      const { scene } = latest.current;
      const hit = fromTarget(event.target);
      if (hit || within(p, scene.bounds)) show(p, hit ?? hitTest(p, scene));
      else setGuide(null);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const zoomAt = (p: Position, factor: number) => {
      const anchor = fractions(p, latest.current.scene.bounds);
      clear();
      updates.push((view) => ({ x: zoomRange(view.x, anchor.x, factor), y: zoomRange(view.y, anchor.y, factor) }));
      schedule();
    };

    const move = (e: PointerEvent) => {
      if (drag && e.pointerId !== drag.id) return;
      pendingPointer = e;
      schedule();
    };
    const down = (e: PointerEvent) => {
      const { scene, view, dragZoom } = latest.current;
      if (e.button !== 0 || drag || gestureScale !== null) return;
      if (!dragZoom && (view === FULL_WINDOW || e.pointerType === "touch")) return;
      const start = local(e);
      if (!within(start, scene.bounds)) return;
      e.preventDefault();
      clear();
      drag = { id: e.pointerId, start, view, scene, box: dragZoom };
      element.setPointerCapture(e.pointerId);
      if (!dragZoom) element.setAttribute("data-panning", "");
    };
    const cancel = () => {
      if (!drag) return;
      const { id } = drag;
      drag = null;
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
      element.removeAttribute("data-panning");
      pendingPointer = null;
      setBox(null);
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.box) {
        const { scene, view, start } = drag;
        const end = clamp(local(e), scene.bounds);
        if (Math.abs(end.x - start.x) >= 8 && Math.abs(end.y - start.y) >= 8) {
          const a = fractions(start, scene.bounds);
          const b = fractions(end, scene.bounds);
          const select = (range: Range, a: number, b: number) =>
            fitRange(intoRange(range, Math.min(a, b)), Math.abs(a - b) * span(range));
          latest.current.onZoom(() => ({ x: select(view.x, a.x, b.x), y: select(view.y, a.y, b.y) }));
        }
      } else {
        pendingPointer = e;
        if (frame) cancelAnimationFrame(frame);
        flush();
      }
      cancel();
    };
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || drag || gestureScale !== null) return;
      const p = local(e);
      if (!within(p, latest.current.scene.bounds)) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      zoomAt(p, Math.exp(Math.max(-50, Math.min(50, delta)) * 0.01));
    };
    const gestureStart = (event: Event) => {
      const e = event as MouseEvent;
      if (!within(local(e), latest.current.scene.bounds)) return;
      e.preventDefault();
      cancel();
      gestureScale = 1;
    };
    const gestureChange = (event: Event) => {
      const e = event as MouseEvent & { scale: number };
      if (gestureScale === null || !(e.scale > 0)) return;
      e.preventDefault();
      zoomAt(clamp(local(e), latest.current.scene.bounds), gestureScale / e.scale);
      gestureScale = e.scale;
    };
    const gestureEnd = (e: Event) => {
      if (gestureScale === null) return;
      e.preventDefault();
      gestureScale = null;
    };
    const focusIn = (e: FocusEvent) => {
      const hit = fromTarget(e.target);
      if (hit) show(hit, hit);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        cancel();
        clear();
      }
    };
    const listeners = [
      ["pointermove", move], ["pointerdown", down], ["pointerup", up], ["pointerleave", clear],
      ["pointercancel", cancel], ["lostpointercapture", cancel], ["wheel", wheel], ["gesturestart", gestureStart],
      ["gesturechange", gestureChange], ["gestureend", gestureEnd], ["focusin", focusIn], ["focusout", clear],
    ] as const;
    for (const [name, listener] of listeners) element.addEventListener(name, listener as EventListener, { passive: false });
    window.addEventListener("keydown", escape);
    window.addEventListener("scroll", clear, true);
    return () => {
      for (const [name, listener] of listeners) element.removeEventListener(name, listener as EventListener);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("scroll", clear, true);
      if (frame) cancelAnimationFrame(frame);
      cancel();
    };
  }, [svg]);

  const { bounds: b, width, height } = scene;
  const current = guide?.hit ? hit : guide && within(guide, b) ? guide : null;
  return (
    <>
      {(current || box) && (
        <svg width={width} height={height} className="pointer-events-none absolute inset-0" aria-hidden="true">
          {current && (
            <g className="benchmark-guides">
              <path d={`M ${current.x} ${b.top} V ${b.bottom + 5} M ${b.left - 5} ${current.y} H ${b.right}`} fill="none" />
              {hit && <circle cx={current.x} cy={current.y} r={hit.point.radius + 3} fill="none" />}
              <text x={current.x} y={b.bottom + 20} textAnchor="middle">{formatX(hit?.point.x ?? scene.xValue(current.x))}</text>
              <text x={b.left - 9} y={current.y + 4} textAnchor="end">{formatY(hit?.point.y ?? scene.yValue(current.y))}</text>
            </g>
          )}
          {box && <rect className="benchmark-zoom-box" x={box.left} y={box.top} width={box.right - box.left} height={box.bottom - box.top} />}
        </svg>
      )}
      {current && hit && <PlotTooltip point={hit.point} index={index} position={current} bounds={b} width={width} height={height} />}
    </>
  );
}

function PlotTooltip({ point, index, position, bounds, width, height }: {
  point: PlotPoint;
  index: string;
  position: Position;
  bounds: Bounds;
  width: number;
  height: number;
}) {
  const { model, spend, parts } = point;
  const rows = useMemo(() => parts.toSorted((a, b) => b.spend - a.spend), [parts]);
  const pad = 10;
  const tipWidth = Math.min(255, Math.max(160, bounds.right - bounds.left - pad * 2), width - 16);
  const maxHeight = Math.max(100, bounds.bottom - bounds.top - pad * 2);
  const estimatedHeight = Math.min(maxHeight, 128 + (spend > 0 ? 28 + rows.length * 18 : 0));
  const left = Math.max(8, Math.min(width - tipWidth - 8, bounds.left + pad));
  const overlapsBottomLeft =
    position.x <= left + tipWidth + 16 && position.y >= bounds.bottom - pad - estimatedHeight - 16;
  return (
    <div
      className="pointer-events-none absolute z-10 overflow-hidden rounded-md border bg-popover/95 px-2.5 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-xs"
      role="tooltip"
      style={{
        width: tipWidth,
        maxHeight,
        left,
        ...(overlapsBottomLeft
          ? { top: bounds.top + 22 }
          : { bottom: height - bounds.bottom + pad }),
      }}
    >
      <div className="mb-1.5 flex items-center gap-1.5 font-medium">
        <CreatorIcon creator={model.creator} color={labColor(model.creator)} className="size-3.5" />
        <span className="truncate">{model.name}</span>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
        <span className="text-muted-foreground">Provider</span>
        <span className="inline-flex items-center justify-end gap-1">
          <span className="inline-block size-2 rounded-full" style={{ background: labColor(model.creator) }} />
          {model.creator}
        </span>
        <span className="text-muted-foreground">Score</span><span className="tabular text-right font-mono">{model.scores[index]?.toFixed(1) ?? "—"}</span>
        <span className="text-muted-foreground">AA cost per task</span><span className="tabular text-right font-mono">{model.cost_per_task === null ? "—" : money(model.cost_per_task)}</span>
        {model.release_date && <><span className="text-muted-foreground">Released</span><span className="tabular text-right font-mono">{model.release_date}</span></>}
      </div>
      {spend > 0 && <div className="mt-1.5 border-t pt-1.5">
        <div className="mb-1 font-medium">Your spend {money(spend)}</div>
        {rows.map((part) => (
          <div key={`${part.model}:${part.level}`} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1 truncate font-mono text-muted-foreground">
              <ModelIcon model={part.model} className="size-3" fallback={false} />
              <span className="truncate">{part.model} · {part.level}</span>
            </span>
            <span className="tabular font-mono">{money(part.spend)}</span>
          </div>
        ))}
      </div>}
    </div>
  );
}
