import { Grid3x3, Server } from "lucide-react";
import { groups, spendOf, sum, type Dataset, type Filters } from "@/lib/aggregate";
import { quantizer } from "@/lib/colors";
import { compact, count, money } from "@/lib/format";
import { normalizePath } from "@/lib/projects";
import type { Update } from "@/lib/state";
import type { TimelinePoint } from "@/lib/types";
import { cn } from "@/lib/utils";
import { HarnessIcon } from "@/components/provider-icon";
import { Panel, Swatch } from "@/components/dashboard/panel";
import { SpendChart } from "@/components/dashboard/spend-chart";

export function HostsView({ ds, filters: f, rows, update }: { ds: Dataset; filters: Filters; rows: TimelinePoint[]; update: Update }) {
  const spend = spendOf(f.cost);
  const sessions = ds.usageDb.sessions(f);
  const hosts = ds.hosts.filter((h) => rows.some((p) => p.host === h) || sessions.some((s) => s.host === h));
  const harnesses = ds.harnesses.filter((h) => rows.some((p) => p.harness === h));
  const cell = (host: string, harness: string) => sum(rows.filter((p) => p.host === host && p.harness === harness), spend);
  const color = quantizer(hosts.flatMap((h) => harnesses.map((x) => cell(h, x))));
  const buckets = groups(rows, f, ds);
  return (
    <>
      <SpendChart ds={ds} filters={f} rows={rows} buckets={buckets} update={update} breakdown="host" className="col-span-12" />
      <Panel title="Hosts" icon={Server} note="Click a host to filter" className="col-span-12 xl:col-span-7" bodyClassName="p-0">
        <table className="w-full text-xs">
          <thead className="text-[10px] tracking-wider text-muted-foreground uppercase">
            <tr>
              <th className="px-4 py-2 text-left font-medium">Host</th>
              <th className="px-4 py-2 text-right font-medium">Spend</th>
              <th className="px-4 py-2 text-right font-medium">Tokens</th>
              <th className="px-4 py-2 text-right font-medium">Sessions</th>
              <th className="px-4 py-2 text-right font-medium">Folders</th>
              <th className="px-4 py-2 text-right font-medium">Requests</th>
              <th className="px-4 py-2 text-left font-medium">Top folder</th>
              <th className="px-4 py-2 text-right font-medium">Last active</th>
            </tr>
          </thead>
          <tbody className="tabular font-mono">
            {hosts.map((h) => {
              const hp = rows.filter((p) => p.host === h);
              const hs = sessions.filter((s) => s.host === h);
              const folders = new Map<string, number>();
              for (const s of hs) folders.set(normalizePath(s.cwd), (folders.get(normalizePath(s.cwd)) ?? 0) + spend(s));
              const topFolder = [...folders].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
              const last = hp.map((p) => p.date).filter(Boolean).sort().at(-1) ?? "—";
              return (
                <tr key={h} onClick={() => update({ host: f.host === h ? "" : h })} className={cn("cursor-pointer border-t hover:bg-muted/60", f.host === h && "bg-muted")}>
                  <td className="px-4 py-1.5 font-sans">
                    <span className="flex items-center gap-1.5">
                      <Swatch color={ds.hostColor(h)} />
                      {h}
                    </span>
                  </td>
                  <td className="px-4 py-1.5 text-right font-semibold">{money(sum(hp, spend))}</td>
                  <td className="px-4 py-1.5 text-right">{compact(sum(hp, (p) => p.tokens.total))}</td>
                  <td className="px-4 py-1.5 text-right">{count(hs.length)}</td>
                  <td className="px-4 py-1.5 text-right">{count(folders.size)}</td>
                  <td className="px-4 py-1.5 text-right">{count(sum(hs, (s) => s.requests))}</td>
                  <td className="max-w-56 truncate px-4 py-1.5" title={topFolder}>
                    {topFolder}
                  </td>
                  <td className="px-4 py-1.5 text-right text-muted-foreground">{last}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
      <Panel title="Host × harness" icon={Grid3x3} note="Spend · darker is more" className="col-span-12 xl:col-span-5">
        <div className="grid gap-px text-xs" style={{ gridTemplateColumns: `minmax(5rem,auto) repeat(${harnesses.length}, minmax(0,1fr))` }}>
          <span />
          {harnesses.map((x) => (
            <span key={x} className="flex items-center justify-center gap-1 truncate px-1 pb-1 text-[10px] tracking-wider text-muted-foreground uppercase">
              <HarnessIcon harness={x} color={ds.harnessColor(x)} className="size-3" />
              <span className="truncate">{x}</span>
            </span>
          ))}
          {hosts.map((h) => (
            <div key={h} className="contents">
              <span className="flex items-center gap-1.5 pr-2">
                <Swatch color={ds.hostColor(h)} />
                {h}
              </span>
              {harnesses.map((x) => {
                const v = cell(h, x);
                const level = color(v);
                const ink = level.replace("--seq-", "--seq-ink-");
                return (
                  <button
                    key={x}
                    type="button"
                    onClick={() => update({ host: h, harness: x })}
                    className="tabular rounded-sm px-1 py-2.5 text-center font-mono text-[11px]"
                    style={{ background: level, color: ink }}
                    title={`${h} · ${x}: ${money(v)}`}
                  >
                    {v ? (Math.abs(v) >= 100 ? `$${compact(v)}` : money(v)) : "—"}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}
