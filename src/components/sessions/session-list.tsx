import { Search } from "lucide-react";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { Input } from "@/components/ui/input";
import { spendOf, type Dataset, type Filters } from "@/lib/aggregate";
import { money } from "@/lib/format";
import { recentSessions, searchSessions } from "@/lib/session-list";
import { openSession } from "@/lib/state";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 80;

export function SessionList({ ds, filters, current, hidden }: {
  ds: Dataset;
  filters: Filters;
  current: { harness: string; id: string };
  hidden: boolean;
}) {
  const { from, to, model, host, harness, undated } = filters;
  const rows = useMemo(() => recentSessions(ds.usageDb.sessions({ from, to, model, host, harness, undated })),
    [ds, from, to, model, host, harness, undated]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<number>();
  const matches = useMemo(() => searchSessions(rows, query), [rows, query]);
  const active = matches.findIndex(({ session: s }) => s.harness === current.harness && s.id === current.id);
  const last = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
  const start = Math.min(last, page ?? Math.max(0, Math.floor(active / PAGE_SIZE))) * PAGE_SIZE;
  const list = useRef<HTMLDivElement>(null);
  const spend = spendOf(filters.cost);

  useLayoutEffect(() => {
    if (hidden) return;
    const selected = list.current?.querySelector('[aria-current="page"]');
    if (selected) selected.scrollIntoView({ block: "nearest" });
    else list.current?.scrollTo(0, 0);
  }, [start, active, hidden, query]);

  return (
    <aside id="session-list" hidden={hidden}
      className={cn("w-52 shrink-0 flex-col border-r bg-[var(--window-background)] xl:w-64", hidden ? "hidden" : "flex")}>
      <div className="px-3 pt-3 pb-2">
        <div className="mb-2 flex items-center justify-between px-1 text-[13px] font-medium">
          Recent sessions <span className="text-xs font-normal text-muted-foreground">{matches.length}</span>
        </div>
        <div className="relative">
          <Search className="absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
          <Input type="search" value={query} aria-label="Search sessions" placeholder="Search sessions"
            onChange={e => { setQuery(e.target.value); setPage(e.target.value.trim() ? 0 : undefined); }}
            className="h-8 bg-background pl-8 text-xs shadow-none" />
        </div>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {!matches.length && <p className="p-2 text-xs text-muted-foreground">No matching sessions</p>}
        {matches.slice(start, start + PAGE_SIZE).map(({ session, name, date, time, folder }, i) => {
          const selected = start + i === active;
          const color = ds.harnessColor(session.harness);
          return (
            <Fragment key={JSON.stringify([session.harness, session.id])}>
              {(!i || matches[start + i - 1].date !== date) && (
                <h3 className="px-2 pt-3 pb-1 text-[11px] font-medium text-muted-foreground">{date}</h3>
              )}
              <button type="button" aria-current={selected ? "page" : undefined}
                title={`${folder} · ${session.host}\n${session.models.join(", ")}\n${session.id}`}
                onClick={() => { if (!selected) openSession(session); }}
                className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left", selected ? "bg-accent" : "hover:bg-foreground/5")}>
                <span className="grid size-6 shrink-0 place-items-center rounded-md"
                  style={{ color, background: "color-mix(in srgb, currentColor 12%, transparent)" }}>
                  {session.models[0] ? (
                    <ModelIcon model={session.models[0]} color={color} className="size-3.5" />
                  ) : (
                    <HarnessIcon harness={session.harness} color={color} className="size-3.5" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">
                    {name} <span className="font-normal text-muted-foreground">{session.branch}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                    <HarnessIcon harness={session.harness} color={color} className="size-3" />
                    <span className="truncate">{session.harness} · {time}</span>
                    <span className="tabular ml-auto">{money(spend(session))}</span>
                  </span>
                </span>
              </button>
            </Fragment>
          );
        })}
      </div>
      {last > 0 && (
        <div className="flex items-center justify-between border-t p-3 text-xs">
          <button disabled={!start} className="disabled:opacity-40" onClick={() => setPage(start / PAGE_SIZE - 1)}>Newer</button>
          <span className="text-muted-foreground">{start / PAGE_SIZE + 1} / {last + 1}</span>
          <button disabled={start / PAGE_SIZE === last} className="disabled:opacity-40" onClick={() => setPage(start / PAGE_SIZE + 1)}>Older</button>
        </div>
      )}
    </aside>
  );
}
