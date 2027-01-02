import { ArrowDown, ArrowUp } from "lucide-react";
import { useMemo } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { Badge } from "@/components/ui/badge";
import { spendOf, type CostMode, type Dataset } from "@/lib/aggregate";
import { compact, count, money } from "@/lib/format";
import { normalizePath } from "@/lib/projects";
import type { SessionRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { Swatch } from "@/components/dashboard/panel";
import { hitRate } from "@/lib/transcript/parse";
import { hitLabel, TokenMix } from "./token-mix";

export const duration = (s: SessionRow) => (s.start && s.end ? Date.parse(s.end) - Date.parse(s.start) : null);

export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const m = Math.round(ms / 60000);
  if (m < 1) return `${Math.round(ms / 1000)}s`;
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

const startLabel = (s: SessionRow) =>
  s.start
    ? new Date(s.start).toLocaleString("en-US", { year: "2-digit", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : (s.first_date ?? "—");

type Key = "start" | "duration" | "spend" | "tokens" | "hit" | "requests" | "tools";

export function SessionTable({
  ds,
  sessions,
  mode = "combined",
  compact: dense = false,
  query = "",
  onOpen,
}: {
  ds: Dataset;
  sessions: SessionRow[];
  mode?: CostMode;
  compact?: boolean;
  query?: string;
  /** Open the transcript of a session. Rows are buttons when this is set. */
  onOpen?: (s: SessionRow) => void;
}) {
  const [sort, setSort] = useViewState<{ key: Key; dir: 1 | -1 }>(
    dense ? "projects.sessionSort" : "sessions.sort", { key: dense ? "start" : "spend", dir: -1 },
  );
  const spend = spendOf(mode);
  const value = (s: SessionRow, k: Key): number =>
    k === "start" ? (s.start ? Date.parse(s.start) : 0) : k === "duration" ? (duration(s) ?? -1) : k === "spend" ? spend(s) : k === "tokens" ? s.tokens.total : k === "hit" ? (hitRate(s.tokens) ?? -1) : k === "requests" ? s.requests : s.tool_calls;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions
      .filter((s) => !q || [s.cwd, s.branch, s.host, s.harness, s.id, ...s.models].some((v) => v?.toLowerCase().includes(q)))
      .sort((a, b) => sort.dir * (value(a, sort.key) - value(b, sort.key)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, sort, query, mode]);
  const head = (key: Key, label: string, right = true) => (
    <th className={cn("px-4 py-2 font-medium", right ? "text-right" : "text-left")} aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: -1 }))}
        className={cn("inline-flex items-center gap-1 uppercase hover:text-foreground", sort.key === key && "text-foreground")}
      >
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );
  return (
    <div className={cn("overflow-auto", dense ? "max-h-80" : "max-h-[36rem]")}>
      <table className="w-full text-xs">
        <thead className="sticky top-0 z-10 bg-background text-[10px] tracking-wider text-muted-foreground shadow-[0_1px_0_var(--border)]">
          <tr>
            {head("start", "Start", false)}
            {head("duration", "Length")}
            {!dense && <th className="px-4 py-2 text-left font-medium uppercase">Host</th>}
            <th className="px-4 py-2 text-left font-medium uppercase">Harness</th>
            {!dense && <th className="px-4 py-2 text-left font-medium uppercase">Folder</th>}
            <th className="px-4 py-2 text-left font-medium uppercase">Models</th>
            {head("spend", "Spend")}
            {head("tokens", "Tokens")}
            {head("hit", "Hit")}
            {head("requests", "Req.")}
            {head("tools", "Tools")}
            {!dense && <th className="px-4 py-2 text-left font-medium uppercase">Coverage</th>}
          </tr>
        </thead>
        <tbody className="tabular font-mono">
          {rows.slice(0, 1000).map((s) => (
            <tr
              key={s.harness + s.id}
              className={cn("border-t hover:bg-muted/60", onOpen && "cursor-pointer")}
              title={s.id}
              tabIndex={onOpen ? 0 : undefined}
              onClick={onOpen && (() => onOpen(s))}
              onKeyDown={onOpen && ((e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen(s)))}
            >
              <td className="px-4 py-1.5 whitespace-nowrap">{startLabel(s)}</td>
              <td className="px-4 py-1.5 text-right whitespace-nowrap">{formatDuration(duration(s))}</td>
              {!dense && (
                <td className="px-4 py-1.5 font-sans">
                  <span className="flex items-center gap-1.5">
                    <Swatch color={ds.hostColor(s.host)} />
                    {s.host}
                  </span>
                </td>
              )}
              <td className="px-4 py-1.5 font-sans">
                <span className="flex items-center gap-1.5">
                  <HarnessIcon harness={s.harness} color={ds.harnessColor(s.harness)} className="size-3.5" />
                  {s.harness}
                </span>
              </td>
              {!dense && (
                <td className="px-4 py-1.5" title={s.cwd ?? ""}>
                  <span className="block max-w-72 truncate">
                    {normalizePath(s.cwd)}
                    {s.branch && <span className="ml-1.5 text-muted-foreground">@{s.branch}</span>}
                  </span>
                </td>
              )}
              <td className="px-4 py-1.5" title={s.models.join(", ")}>
                {s.models.length ? (
                  <span className="flex max-w-52 items-center gap-1.5">
                    <ModelIcon model={s.models[0]} color={ds.modelColor(s.models[0])} className="size-3.5" />
                    <span className="truncate">{s.models.join(", ")}</span>
                  </span>
                ) : "—"}
              </td>
              <td className="px-4 py-1.5 text-right font-semibold">{money(spend(s))}</td>
              <td className="px-4 py-1.5 text-right">
                <span className="inline-flex flex-col items-end gap-0.5">
                  {compact(s.tokens.total)}
                  <TokenMix tokens={s.tokens} className="h-1 w-14" />
                </span>
              </td>
              <td className="px-4 py-1.5 text-right">{hitLabel(hitRate(s.tokens))}</td>
              <td className="px-4 py-1.5 text-right">{count(s.requests)}</td>
              <td className="px-4 py-1.5 text-right">{count(s.tool_calls)}</td>
              {!dense && (
                <td className="px-4 py-1.5 font-sans">
                  {s.verification_observations ? (
                    <Badge variant="outline" className="border-warning/40 bg-warning-surface text-[10px] text-warning">Snapshot issue</Badge>
                  ) : s.unpriced_observations ? (
                    <Badge variant="outline" className="border-warning/40 bg-warning-surface text-[10px] text-warning">Unpriced</Badge>
                  ) : null}
                </td>
              )}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={12} className="py-8 text-center font-sans text-muted-foreground">
                No sessions match
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {rows.length > 1000 && <div className="px-4 py-2 text-[11px] text-muted-foreground">Showing 1,000 of {count(rows.length)} sessions</div>}
    </div>
  );
}
