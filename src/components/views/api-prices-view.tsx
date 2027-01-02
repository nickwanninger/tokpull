import { ChevronLeft, ChevronRight, Pin, Search } from "lucide-react";
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { usePriceCatalog } from "@/hooks/use-price-catalog";
import { useViewState } from "@/hooks/use-view-state";
import { ModelIcon } from "@/components/provider-icon";
import { Empty, Panel, Swatch } from "@/components/dashboard/panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Dataset, Filters } from "@/lib/aggregate";
import { mixOf, PRICE_SERVICES, rateAxis, ratesFor, workloadRate, type Mix, type PriceCatalog, type PriceModel, type PriceService, type Rates, type RateScale } from "@/lib/api-prices";
import { compact, count, money } from "@/lib/format";
import { isNative, type Config } from "@/lib/native";
import { PriceCrossovers } from "./price-crossovers";
import { displayedTicks, PriceAxis, PriceOverview, RATE_COLORS, RATE_LABELS, RateMarks } from "./price-rate-plot";

const PAGE_SIZE = 50;
const PIN_LIMIT = 4;
const CONTEXTS = { "0": "Up to 128K", "128001": "Above 128K", "200001": "Above 200K", "256001": "Above 256K", "272001": "Above 272K" };
const SORTS = { tokens: "Most tokens", release: "Newest release", cost: "Lowest mix cost", input: "Lowest input rate", output: "Lowest output rate", name: "Model A–Z" } as const;
type Sort = keyof typeof SORTS;

type PriceRow = PriceModel & { rates: Rates; cost: number | null; tokens: number; names: string[] };

function Choice<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: Readonly<Record<T, string>>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <Select value={value} onValueChange={(value) => onChange(value as T)}>
      <SelectTrigger aria-label={label} size="sm" className="text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        {Object.entries<string>(options).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function compareBy(sort: Sort, a: PriceRow, b: PriceRow) {
  switch (sort) {
    case "tokens": return b.tokens - a.tokens;
    case "release": return (b.release_date ?? "").localeCompare(a.release_date ?? "");
    case "cost": return (a.cost ?? Infinity) - (b.cost ?? Infinity);
    case "input": return (a.rates[0] ?? Infinity) - (b.rates[0] ?? Infinity);
    case "output": return (a.rates[1] ?? Infinity) - (b.rates[1] ?? Infinity);
    case "name": return a.id.localeCompare(b.id);
  }
}

export function ApiPricesView({ ds, filters, pricing, viewport }: {
  ds?: Dataset; filters: Filters; pricing?: Config["pricing"]; viewport: RefObject<HTMLDivElement | null>;
}) {
  const { catalog, error } = usePriceCatalog(ds?.models, pricing);

  if (!isNative) return <Empty label="API prices use the desktop app's price cache" />;
  if (error) return <p role="alert" className="p-4 text-sm text-destructive">{error}</p>;
  if (!catalog) return <Empty label="Loading API prices…" />;
  if (!catalog.models.length) return <Empty label="No cached API prices. Run a sync or add rates in Settings." />;
  return <CatalogView catalog={catalog} ds={ds} filters={filters} viewport={viewport} />;
}

function CatalogView({ catalog, ds, filters: { from, to, host, harness, model, undated }, viewport }: {
  catalog: PriceCatalog; ds?: Dataset; filters: Filters; viewport: RefObject<HTMLDivElement | null>;
}) {
  const [service, setService] = useViewState<PriceService>("prices.service", "standard");
  const [context, setContext] = useViewState("prices.context", "0");
  const [writeTime, setWriteTime] = useViewState<"default" | "hour">("prices.writeTime", "default");
  const [mix, setMix] = useViewState<Mix>("prices.mix", { output: 20, read: 0, write: 0 });
  const [scale, setScale] = useViewState<RateScale>("prices.scale", "log");
  const [sort, setSort] = useViewState<Sort>("prices.sort", "tokens");
  const [search, setSearch] = useViewState("prices.search", "");
  const deferredSearch = useDeferredValue(search);
  const [usedOnly, setUsedOnly] = useViewState("prices.usedOnly", false);
  const [page, setPage] = useViewState("prices.page", 0);
  const table = useRef<HTMLTableElement>(null);
  const [plotWidth, setPlotWidth] = useState(360);
  const [target, setTarget] = useState<{ row: number }>();
  const [shownRows, setShownRows] = useState({ first: 0, end: 1 });

  const usage = useMemo(() => ds?.usageDb.tokensByModel({ from, to, host, harness, model, undated }) ?? [], [ds, from, to, host, harness, model, undated]);
  const usageMix = useMemo(() => mixOf(usage), [usage]);
  const rows = useMemo(() => {
    const matches = new Map(Object.entries(catalog.usage_matches));
    const usageById = new Map<string, number>();
    const namesById = new Map<string, string[]>();
    for (const [name, id] of matches) {
      const names = namesById.get(id);
      if (names) names.push(name);
      else namesById.set(id, [name]);
    }
    for (const row of usage) {
      const id = matches.get(row.model);
      if (id) usageById.set(id, (usageById.get(id) ?? 0) + row.total);
    }
    return catalog.models.map((model): PriceRow => {
      const rates = ratesFor(model, service, Number(context), writeTime === "hour");
      return { ...model, rates, cost: workloadRate(rates, mix), tokens: usageById.get(model.id) ?? 0, names: namesById.get(model.id) ?? [] };
    });
  }, [catalog, usage, service, context, writeTime, mix]);
  const visible = useMemo(() => {
    const searchTerms = deferredSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((row) => {
      if (usedOnly && !row.tokens) return false;
      const name = [row.id, ...row.names].join(" ").toLowerCase();
      return searchTerms.every((term) => name.includes(term));
    }).sort((a, b) => compareBy(sort, a, b) || a.id.localeCompare(b.id));
  }, [rows, deferredSearch, usedOnly, sort]);
  const visibleRates = useMemo(() => visible.map((row) => row.rates), [visible]);
  const overviewAxis = useMemo(() => rateAxis(visibleRates, scale), [visibleRates, scale]);

  const [pinned, setPinned] = useViewState("prices.pinned", () => rows.filter((row) => row.rates[0] !== null && row.rates[1] !== null)
    .sort((a, b) => b.tokens - a.tokens || compareBy("cost", a, b)).slice(0, 2).map((row) => row.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const activePins = pinned.filter((id) => byId.has(id));
  const comparison = activePins.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  const togglePin = (id: string) => {
    if (activePins.includes(id)) setPinned(activePins.filter((pinnedId) => pinnedId !== id));
    else if (activePins.length < PIN_LIMIT) setPinned([...activePins, id]);
  };

  const lastPage = Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1);
  const shownPage = Math.min(page, lastPage);
  const start = shownPage * PAGE_SIZE;
  const pageRows = useMemo(() => visible.slice(start, start + PAGE_SIZE), [visible, start]);
  const axis = useMemo(() => rateAxis(pageRows.map((row) => row.rates), scale), [pageRows, scale]);
  const ticks = useMemo(() => displayedTicks(axis, plotWidth), [axis, plotWidth]);
  const log = scale === "log";
  const goToRow = (row: number) => {
    setPage(Math.floor(row / PAGE_SIZE));
    setTarget({ row });
  };

  useLayoutEffect(() => {
    if (!target) return;
    const pane = viewport.current;
    const element = table.current;
    const row = element?.tBodies[0]?.rows[target.row - start];
    if (pane && row) {
      pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - (element.tHead?.offsetHeight ?? 0);
    }
    setTarget(undefined);
  }, [target, start, viewport]);

  useLayoutEffect(() => {
    const pane = viewport.current;
    const element = table.current;
    if (!pane || !element) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const bounds = pane.getBoundingClientRect();
      const top = Math.max(bounds.top, element.getBoundingClientRect().top) + (element.tHead?.offsetHeight ?? 0);
      const rows = Array.from(element.tBodies[0].rows, (row) => row.getBoundingClientRect());
      const first = rows.findIndex((row) => row.bottom > top && row.top < bounds.bottom);
      const last = rows.findLastIndex((row) => row.bottom > top && row.top < bounds.bottom);
      if (first < 0) return;
      const next = { first: start + first, end: start + last + 1 };
      setShownRows((previous) => previous.first === next.first && previous.end === next.end ? previous : next);
    };
    const scheduleUpdate = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    pane.addEventListener("scroll", scheduleUpdate, { passive: true });
    const resize = new ResizeObserver(scheduleUpdate);
    resize.observe(pane);
    resize.observe(element);
    return () => {
      pane.removeEventListener("scroll", scheduleUpdate);
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [start, pageRows.length, viewport]);

  const railWindow = Math.min(start + pageRows.length, shownRows.end);
  const railStart = Math.max(start, Math.min(railWindow - 1, shownRows.first));
  const railEnd = Math.max(railStart + 1, railWindow);

  return (
    <main className="flex flex-col gap-px bg-border">
      <div className="flex flex-wrap items-center gap-2 bg-background px-4 py-3">
        <Choice label="Service tier" options={PRICE_SERVICES} value={service} onChange={setService} />
        <Choice label="Input context" options={CONTEXTS} value={context} onChange={setContext} />
        <Choice label="Cache write duration" options={{ default: "Default cache write", hour: "1-hour cache write" }} value={writeTime} onChange={setWriteTime} />
      </div>
      <Panel title="Model rates" bodyClassName="p-0 pt-2" actions={
        <PriceCrossovers models={comparison} mix={mix} onMix={setMix} usageMix={usageMix} onRemove={togglePin} />
      }>
        <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
          <div className="relative min-w-40 flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
            <Input type="search" aria-label="Search models" placeholder="Search models" value={search} onChange={(event) => {
              setSearch(event.currentTarget.value);
              setPage(0);
            }} className="h-8 pl-8 text-xs" />
          </div>
          <Choice label="Sort models" options={SORTS} value={sort} onChange={(sort) => { setSort(sort); setPage(0); }} />
          <Choice label="Rate scale" options={{ linear: "Linear scale", log: "Log scale" }} value={scale} onChange={setScale} />
          {ds && <label className="flex items-center gap-1.5 text-xs">
            <Checkbox checked={usedOnly} onCheckedChange={(checked) => { setUsedOnly(checked === true); setPage(0); }} />
            Used only
          </label>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-2 text-[11px] text-muted-foreground">
          {RATE_LABELS.map((label, index) => (
            <span key={label} className="inline-flex items-center gap-1"><Swatch color={RATE_COLORS[index]} className="size-1.5 rounded-full" />{label}</span>
          ))}
        </div>
        {pageRows.length ? (
          <div className="flex items-start">
            <div className="min-w-0 flex-1">
              <table ref={table} className="w-full table-fixed text-xs">
                <colgroup><col className="w-8" /><col className="w-1/4" /><col /></colgroup>
                <thead className="sticky top-0 z-10 bg-background text-muted-foreground shadow-[0_1px_0_var(--border)]">
                  <tr>
                    <th scope="col"><span className="sr-only">Row</span></th>
                    <th scope="col" className="px-2 text-left font-medium">Model</th>
                    <th scope="col" className="font-medium"><PriceAxis axis={axis} ticks={ticks} onWidth={setPlotWidth} /></th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((row, index) => {
                    const isPinned = activePins.includes(row.id);
                    const usage = ds ? `${count(row.tokens)} tokens` : "";
                    const cost = row.cost === null ? "Mix cost unavailable" : `Mix ${money(row.cost)} per 1M tokens`;
                    const detail = sort === "cost" ? cost : [row.release_date, ds && `${compact(row.tokens)} tokens`].filter(Boolean).join(" · ");
                    return (
                      <tr key={row.id} className="border-t hover:bg-muted/25">
                        <td className="pl-3 font-mono text-[11px] text-muted-foreground">{start + index + 1}</td>
                        <th scope="row" className="px-2 text-left font-medium">
                          <div className="flex min-w-0 items-center gap-2">
                            <ModelIcon model={row.id} className="size-4" />
                            <div className="min-w-0 flex-1" title={[row.id, ...row.names, row.release_date, usage, cost, row.overridden ? "Rate override" : ""].filter(Boolean).join("\n")}>
                              <div className="truncate text-[13px]">{row.id}{row.overridden && <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">Override</span>}</div>
                              {detail && <div className="truncate text-[10px] font-normal text-muted-foreground">{detail}</div>}
                            </div>
                            <Button variant={isPinned ? "secondary" : "ghost"} size="icon-xs" aria-pressed={isPinned} aria-label={`${isPinned ? "Unpin" : "Pin"} ${row.id}`} title={isPinned ? "Unpin model" : activePins.length >= PIN_LIMIT ? "Unpin a model to add another" : "Compare model"} disabled={!isPinned && activePins.length >= PIN_LIMIT} onClick={() => togglePin(row.id)}>
                              <Pin className={isPinned ? "fill-current" : "text-muted-foreground"} />
                            </Button>
                          </div>
                        </th>
                        <td><RateMarks rates={row.rates} axis={axis} ticks={ticks} log={log} width={plotWidth} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {(lastPage > 0 || railEnd - railStart < pageRows.length) && (
              <aside className="sticky top-12 hidden shrink-0 px-1.5 pt-2 sm:block">
                <PriceOverview rows={visibleRates} axis={overviewAxis} log={log}
                  first={railStart} end={railEnd} onNavigate={goToRow} />
              </aside>
            )}
          </div>
        ) : <Empty label="No matching models" />}
        {visible.length > 0 && (
          <div className="flex items-center justify-end gap-2 border-t px-4 py-2">
            <span className="tabular text-xs text-muted-foreground" aria-live="polite">{count(start + 1)}–{count(start + pageRows.length)} of {count(visible.length)}</span>
            <Button variant="outline" size="icon-xs" aria-label="Previous page" disabled={shownPage === 0} onClick={() => goToRow(start - PAGE_SIZE)}><ChevronLeft /></Button>
            <Button variant="outline" size="icon-xs" aria-label="Next page" disabled={shownPage === lastPage} onClick={() => goToRow(start + PAGE_SIZE)}><ChevronRight /></Button>
          </div>
        )}
      </Panel>
    </main>
  );
}
