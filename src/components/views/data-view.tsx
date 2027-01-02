import { CircleAlert, FileWarning, Receipt, ShieldCheck, Tag } from "lucide-react";
import type { ReactNode } from "react";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { Badge } from "@/components/ui/badge";
import type { Dataset } from "@/lib/aggregate";
import { count, money } from "@/lib/format";
import { PAYER_LABELS } from "@/lib/subscriptions";
import { Panel } from "@/components/dashboard/panel";

export function DataView({ ds }: { ds: Dataset }) {
  const s = ds.summary;
  const audits = (s.verification.claude_sessions ?? []).filter((a) => a.issues.length);
  const unpriced = Object.entries(s.models).filter(([, m]) => m.unpriced_sessions > 0).sort((a, b) => b[1].unpriced_sessions - a[1].unpriced_sessions);
  const errors = Object.entries(s.parse_errors);
  const subs = Object.entries(s.subscriptions ?? {}).flatMap(([name, periods]) => periods.map((p) => ({ name, ...p })));
  const fetched = s.pricing?.fetched_at ? new Date(s.pricing.fetched_at * 1000).toLocaleString() : "—";
  return (
    <>
      <Panel title="Summary" icon={ShieldCheck} className="col-span-12 lg:col-span-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
          {[
            ["Generated", new Date(s.generated_at).toLocaleString()],
            ["Summary version", String(s.version)],
            ["Files scanned", count(s.files_scanned)],
            ["Sessions", count(ds.sessionCount)],
            ["Verification", s.verification.status],
            ["Price table", s.pricing?.status ?? "—"],
            ["Prices fetched", fetched],
            ["Table SHA-256", s.pricing?.table_sha256?.slice(0, 16) ?? "—"],
          ].map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="truncate font-mono">{v}</dd>
            </div>
          ))}
        </dl>
        {s.pricing?.warnings?.map((w) => (
          <p key={w} className="mt-2 text-xs text-warning">
            {w}
          </p>
        ))}
      </Panel>
      <Panel title="Unpriced models" icon={Tag} note={`${unpriced.length} models`} className="col-span-12 lg:col-span-4" bodyClassName="p-0">
        <List
          rows={unpriced.map(([m, v]) => ({
            key: m,
            label: m,
            icon: <ModelIcon model={m} color={ds.modelColor(m)} className="size-3.5" />,
            value: `${count(v.unpriced_sessions)} of ${count(v.sessions)} sessions`,
          }))}
          empty="Every model has a price"
        />
      </Panel>
      <Panel title="Parse errors" icon={FileWarning} note={`${errors.length} files`} className="col-span-12 lg:col-span-4" bodyClassName="p-0">
        <List rows={errors.map(([file, n]) => ({ key: file, label: file, value: `${count(n)} records` }))} empty="No parse errors" />
      </Panel>
      <Panel title="Snapshot discrepancies" icon={CircleAlert} note={`${audits.length} Claude sessions`} className="col-span-12" bodyClassName="p-0">
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background text-[10px] tracking-wider text-muted-foreground uppercase shadow-[0_1px_0_var(--border)]">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Session</th>
                <th className="px-4 py-2 text-left font-medium">Issue</th>
                <th className="px-4 py-2 text-left font-medium">Model</th>
                <th className="px-4 py-2 text-left font-medium">Detail</th>
                <th className="px-4 py-2 text-left font-medium">File</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {audits.flatMap((a) =>
                a.issues.map((issue, i) => {
                  const { type, model, ...rest } = issue;
                  return (
                    <tr key={a.session_id + i} className="border-t align-top">
                      <td className="px-4 py-1.5">{a.session_id.slice(0, 8)}</td>
                      <td className="px-4 py-1.5">
                        <Badge variant="outline" className="border-warning/40 bg-warning-surface text-[10px] text-warning">
                          {type.replaceAll("_", " ")}
                        </Badge>
                      </td>
                      <td className="px-4 py-1.5">
                        {model ? (
                          <span className="inline-flex items-center gap-1.5">
                            <ModelIcon model={model} color={ds.modelColor(model)} className="size-3.5" />
                            {model}
                          </span>
                        ) : "—"}
                      </td>
                      <td className="max-w-96 truncate px-4 py-1.5 text-muted-foreground" title={JSON.stringify(rest)}>
                        {JSON.stringify(rest)}
                      </td>
                      <td className="max-w-72 truncate px-4 py-1.5 text-muted-foreground" title={a.snapshot_file ?? ""}>
                        {a.snapshot_file}
                      </td>
                    </tr>
                  );
                }),
              )}
              {!audits.length && (
                <tr>
                  <td colSpan={5} className="py-8 text-center font-sans text-muted-foreground">
                    No discrepancies
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title="Subscription periods" icon={Receipt} note="From tokpull.yaml" className="col-span-12" bodyClassName="p-0">
        <List
          rows={subs.map((p, index) => ({
            key: `${p.name}:${p.payer}:${index}`,
            label: `${p.name} · ${PAYER_LABELS[p.payer]}`,
            icon: <HarnessIcon harness={p.name} color={ds.harnessColor(p.name)} className="size-3.5" />,
            value: `${p.monthly_usd === null ? "Unknown fee" : money(p.monthly_usd) + "/mo"} · ${p.outside_dataset ? "before dataset" : (p.start ?? "no dated usage") + (p.start_inferred ? "*" : "")} → ${p.end ?? "ongoing"}`,
          }))}
          empty="Set subscriptions in tokpull.yaml"
        />
        {subs.some((p) => p.start_inferred) && <p className="px-4 pb-2 text-[11px] text-muted-foreground">* Start inferred from the first dated usage.</p>}
      </Panel>
    </>
  );
}

function List({ rows, empty }: { rows: { key: string; label: string; value: string; icon?: ReactNode }[]; empty: string }) {
  if (!rows.length) return <p className="px-4 py-6 text-center text-xs text-muted-foreground">{empty}</p>;
  return (
    <ul className="max-h-72 overflow-auto text-xs">
      {rows.map(({ key, label, value, icon }) => (
        <li key={key} className="flex items-center justify-between gap-3 border-t px-4 py-1.5 first:border-t-0">
          <span className="flex min-w-0 items-center gap-1.5 truncate font-mono" title={label}>
            {icon}
            <span className="truncate">{label}</span>
          </span>
          <span className="shrink-0 text-muted-foreground">{value}</span>
        </li>
      ))}
    </ul>
  );
}
