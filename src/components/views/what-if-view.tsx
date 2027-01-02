import { useMemo } from "react";
import { ModelIcon } from "@/components/provider-icon";
import { Empty, Panel } from "@/components/dashboard/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePriceCatalog } from "@/hooks/use-price-catalog";
import { useViewState } from "@/hooks/use-view-state";
import { COST_LABELS, spendOf, sum, type Dataset, type Filters } from "@/lib/aggregate";
import { estimateReplacementCost, ratesFor } from "@/lib/api-prices";
import { count, money } from "@/lib/format";
import type { Config } from "@/lib/native";

const PAGE_SIZE = 50;

export function WhatIfView({ ds, filters, pricing }: {
  ds: Dataset; filters: Filters; pricing?: Config["pricing"];
}) {
  const { catalog, error } = usePriceCatalog(ds.models, pricing);
  const [search, setSearch] = useViewState("what-if.search", "");
  const [limit, setLimit] = useViewState("what-if.limit", PAGE_SIZE);
  const { from, to, host, harness, model, undated, cost } = filters;
  const { tokens, spend } = useMemo(() => {
    const scope = { from, to, host, harness, model, undated };
    const rows = ds.usageDb.tokensByModel(scope);
    return {
      tokens: {
        input: sum(rows, (row) => row.input),
        output: sum(rows, (row) => row.output),
        cache_read: sum(rows, (row) => row.cache_read),
        cache_write: sum(rows, (row) => row.cache_write),
        total: sum(rows, (row) => row.total),
      },
      spend: sum(ds.usageDb.modelSpend(scope), spendOf(cost)),
    };
  }, [ds, from, to, host, harness, model, undated, cost]);

  const rows = useMemo(() => {
    const terms = search.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return (catalog?.models ?? []).flatMap((model) => {
      const id = model.id.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!terms.every((term) => id.includes(term))) return [];
      const cost = estimateReplacementCost(tokens, ratesFor(model, "standard", 0, false));
      return cost === null ? [] : [{ id: model.id, cost }];
    }).sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id));
  }, [catalog, search, tokens]);

  const totals = [
    ["Selected spend", money(spend)],
    ["Input tokens", count(tokens.input)],
    ["Output tokens", count(tokens.output)],
    ["Cache read tokens", count(tokens.cache_read)],
    ["Cache write tokens", count(tokens.cache_write)],
  ];
  return (
    <main>
      <Panel title="Selected activity" note={COST_LABELS[cost]}>
        <dl className="grid grid-cols-2 gap-4 rounded-md border p-4 sm:grid-cols-5">
          {totals.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      <Panel title="Replacement models" className="border-t">
        <p className="mb-3 max-w-prose text-xs text-muted-foreground">
          Each estimate uses the same token counts at current standard rates for the base context tier.
          If a cache rate is missing, those tokens use the regular input rate.
        </p>
        <Input type="search" aria-label="Search replacement models" placeholder="Search models"
          className="mb-3 max-w-sm" value={search} onChange={(event) => {
            setSearch(event.target.value);
            setLimit(PAGE_SIZE);
          }} />
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p>
          : !tokens.total ? <Empty label="No tokens in the selected activity" />
          : !catalog ? <Empty label="Loading API prices…" />
          : !catalog.models.length ? <Empty label="No cached API prices. Run a sync or add rates in Settings." />
          : !rows.length ? <Empty label="No matching models with standard input and output rates" />
          : <>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-4 py-2">Model</th>
                      <th scope="col" className="px-4 py-2 text-right">Estimated cost</th>
                      <th scope="col" className="px-4 py-2 text-right">Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, limit).map((row) => {
                      const difference = row.cost - spend;
                      return (
                        <tr key={row.id} className="border-t">
                          <th scope="row" className="break-all px-4 py-2 text-xs font-medium">
                            <span className="flex items-center gap-2">
                              <ModelIcon model={row.id} className="size-4" />
                              <span>{row.id}</span>
                            </span>
                          </th>
                          <td className="px-4 py-2 text-right tabular-nums">{money(row.cost)}</td>
                          <td className="px-4 py-2 text-right tabular-nums">{difference > 0 ? "+" : ""}{money(difference)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {rows.length > limit && (
                <Button variant="outline" size="sm" className="mt-3 self-start"
                  onClick={() => setLimit(limit + PAGE_SIZE)}>Show more models</Button>
              )}
            </>}
      </Panel>
    </main>
  );
}
