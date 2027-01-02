import type { Update } from "@/lib/state";
import { ArrowDown, ArrowUp, Download, Search, Table2 } from "lucide-react";
import { useMemo } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { ModelIcon } from "@/components/provider-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bucketOf, spendOf, sum, type Bucket, type Dataset, type Filters, type ModelRow } from "@/lib/aggregate";
import { compact, count, money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Panel } from "./panel";

type SortKey = "model" | "recorded" | "estimated" | "spend" | "tokens" | "cache" | "sessions";
const COLUMNS: { key: SortKey; label: string; title?: string }[] = [
  { key: "model", label: "Model" },
  { key: "recorded", label: "Recorded" },
  { key: "estimated", label: "Estimated" },
  { key: "spend", label: "Selected spend" },
  { key: "tokens", label: "Tokens" },
  { key: "cache", label: "Cache read %", title: "Cache read tokens as a percentage of all input tokens" },
  { key: "sessions", label: "Sessions" },
];

function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values.map(Math.abs), 1e-12);
  const w = 96;
  const h = 22;
  const step = w / values.length;
  return (
    <svg width={w} height={h} className="block" aria-hidden>
      {values.map((v, i) => {
        const bh = Math.max((Math.abs(v) / max) * (h - 2), v ? 1 : 0);
        return <rect key={i} x={i * step} y={h - bh} width={Math.max(step - 1, 1)} height={bh} rx={0.5} fill={color} />;
      })}
    </svg>
  );
}

function csv(rows: ModelRow[]) {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["model", "harnesses", "recorded_usd", "estimated_usd", "selected_spend_usd", "tokens", "cache_read_pct", "sessions", "issues", "unpriced"];
  const body = rows.map((r) =>
    [r.model, r.harnesses.join(" "), r.recorded, r.estimated, r.spend, r.tokens, r.cache.toFixed(2), r.sessions, r.issues, r.unpriced].map(cell).join(","),
  );
  const url = URL.createObjectURL(new Blob([[head.join(","), ...body].join("\n")], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "tokpull-models.csv" });
  a.click();
  URL.revokeObjectURL(url);
}

export function ModelLedger({
  ds,
  filters: f,
  models,
  buckets,
  update,
}: {
  ds: Dataset;
  filters: Filters;
  models: ModelRow[];
  buckets: Bucket[];
  update: Update;
}) {
  const [query, setQuery] = useViewState("models.ledger.query", "");
  const [sort, setSort] = useViewState<{ key: SortKey; dir: 1 | -1 }>("models.ledger.sort", { key: "spend", dir: -1 });
  const spend = spendOf(f.cost);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models
      .filter((r) => !q || r.model.toLowerCase().includes(q) || r.harnesses.some((h) => h.includes(q)))
      .sort((a, b) =>
        sort.key === "model" ? sort.dir * a.model.localeCompare(b.model) : sort.dir * ((a[sort.key] as number) - (b[sort.key] as number)),
      );
  }, [models, query, sort]);
  const trend = (r: ModelRow) => {
    const by = new Map<string, number>();
    for (const p of r.rows) if (p.date) by.set(bucketOf(p.date, f.grain), (by.get(bucketOf(p.date, f.grain)) ?? 0) + spend(p));
    return buckets.map((b) => by.get(b.date) ?? 0);
  };
  const toggle = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: key === "model" ? 1 : -1 }));

  return (
    <Panel
      title="Model ledger"
      icon={Table2}
      note={`${rows.length} models · known amounts in USD`}
      className="col-span-12"
      bodyClassName="p-0"
      actions={
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a model or harness"
              className="h-7 w-56 pl-7 text-xs"
              aria-label="Find a model"
            />
          </div>
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => csv(rows)}>
            <Download /> CSV
          </Button>
        </>
      }
    >
      <div className="max-h-[32rem] overflow-auto">
        <Table className="text-xs">
          <TableHeader className="sticky top-0 z-10 bg-background shadow-[0_1px_0_var(--border)]">
            <TableRow className="hover:bg-transparent">
              {COLUMNS.map((c) => (
                <TableHead
                  key={c.key}
                  className={cn("h-8 px-4 text-[10px] tracking-wider uppercase", c.key !== "model" && "text-right")}
                  aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    title={c.title}
                    onClick={() => toggle(c.key)}
                    className={cn("inline-flex items-center gap-1 hover:text-foreground", sort.key === c.key && "text-foreground")}
                  >
                    {c.label}
                    {sort.key === c.key && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                  </button>
                </TableHead>
              ))}
              <TableHead className="h-8 px-4 text-[10px] tracking-wider uppercase">Trend</TableHead>
              <TableHead className="h-8 px-4 text-[10px] tracking-wider uppercase">Coverage</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="tabular font-mono">
            {rows.map((r) => (
              <TableRow key={r.model} className={cn(f.model === r.model && "bg-muted")}>
                <TableCell className="max-w-72 px-4 py-1.5">
                  <button
                    type="button"
                    className="flex min-w-0 items-center gap-2 hover:underline"
                    title={`Filter to ${r.model}`}
                    onClick={() => update({ model: f.model === r.model ? "" : r.model })}
                  >
                    <ModelIcon model={r.model} color={ds.modelColor(r.model)} className="size-3.5" />
                    <span className="truncate">{r.model}</span>
                    <span className="truncate font-sans text-[10px] text-muted-foreground">{r.harnesses.join(", ")}</span>
                  </button>
                </TableCell>
                <TableCell className="px-4 py-1.5 text-right">{money(r.recorded)}</TableCell>
                <TableCell className="px-4 py-1.5 text-right">{money(r.estimated)}</TableCell>
                <TableCell className="px-4 py-1.5 text-right font-semibold">{money(r.spend)}</TableCell>
                <TableCell className="px-4 py-1.5 text-right" title={count(r.tokens)}>
                  {compact(r.tokens)}
                </TableCell>
                <TableCell className="px-4 py-1.5 text-right">{r.cache.toFixed(1)}%</TableCell>
                <TableCell className="px-4 py-1.5 text-right">{count(r.sessions)}</TableCell>
                <TableCell className="px-4 py-1.5">
                  <Spark values={trend(r)} color={ds.modelColor(r.model)} />
                </TableCell>
                <TableCell className="px-4 py-1.5 font-sans">
                  {r.issues ? (
                    <Badge variant="outline" className="border-warning/40 bg-warning-surface text-[10px] text-warning">
                      Snapshot issue
                    </Badge>
                  ) : r.unpriced ? (
                    <Badge variant="outline" className="border-warning/40 bg-warning-surface text-[10px] text-warning">
                      Unpriced
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] text-muted-foreground">
                      Priced
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {!rows.length && (
              <TableRow>
                <TableCell colSpan={9} className="py-8 text-center font-sans text-muted-foreground">
                  No models match these filters
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex justify-end gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground">
        <span>
          Total <span className="tabular font-mono text-foreground">{money(sum(rows, (r) => r.spend))}</span>
        </span>
      </div>
    </Panel>
  );
}
