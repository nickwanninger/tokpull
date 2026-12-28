import { FileWarning, Loader2, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Swatch } from "@/components/dashboard/panel";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { spendOf, type CostMode, type Dataset } from "@/lib/aggregate";
import { TOKEN_COLORS, TOKEN_LABELS } from "@/lib/colors";
import { compact, count, money } from "@/lib/format";
import { isNative } from "@/lib/native";
import { normalizePath } from "@/lib/projects";
import { hasTranscript, loadTranscript, type LoadedTranscript } from "@/lib/transcript";
import { hitRate } from "@/lib/transcript/parse";
import type { SessionRow } from "@/lib/types";
import { duration, formatDuration } from "./session-table";
import { hitLabel, TokenMix } from "./token-mix";
import { Turns, turnText, type ViewOptions } from "./transcript-view";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; transcript: LoadedTranscript };

function useTranscript(session: SessionRow): State {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    if (!hasTranscript(session.harness)) {
      setState({ status: "error", message: `The collected ${session.harness} files hold usage only, not the conversation.` });
      return;
    }
    if (!isNative) {
      setState({ status: "error", message: "Transcripts are available in the desktop app only." });
      return;
    }
    let live = true;
    setState({ status: "loading" });
    loadTranscript(session.harness, session.sources, session.id).then(
      (transcript) => live && setState({ status: "ready", transcript }),
      (e) => live && setState({ status: "error", message: String(e instanceof Error ? e.message : e) }),
    );
    return () => {
      live = false;
    };
  }, [session]);
  return state;
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-background px-3 py-2">
      <dt className="text-[10px] tracking-wider text-muted-foreground uppercase">{label}</dt>
      <dd className="tabular truncate font-mono text-sm font-semibold">{children}</dd>
    </div>
  );
}

export function TranscriptSheet({ ds, session, mode, onClose }: { ds: Dataset; session: SessionRow; mode: CostMode; onClose: () => void }) {
  const state = useTranscript(session);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<ViewOptions>({ thinking: true, context: false, expand: false });
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const turns = state.status === "ready" ? state.transcript.turns : [];
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? turns.filter((t) => turnText(t).toLowerCase().includes(q)) : turns;
  }, [turns, query]);

  const t = session.tokens;
  const toggle = (key: keyof ViewOptions, label: string) => (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Switch size="sm" checked={options[key]} onCheckedChange={(v) => setOptions((o) => ({ ...o, [key]: v }))} />
      {label}
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Session transcript">
      <button type="button" aria-label="Close" className="absolute inset-0 animate-in bg-black/30 fade-in" onClick={onClose} tabIndex={-1} />
      <section className="relative flex h-full w-[min(64rem,100vw)] min-w-0 animate-in flex-col border-l bg-background shadow-2xl duration-200 slide-in-from-right-8">
        <header className="flex flex-col gap-3 border-b px-5 pt-4 pb-3">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="truncate font-mono text-sm font-semibold" title={session.cwd ?? ""}>
                {normalizePath(session.cwd)}
                {session.branch && <span className="ml-1.5 font-normal text-muted-foreground">@{session.branch}</span>}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Swatch color={ds.harnessColor(session.harness)} />
                  {session.harness}
                </span>
                <span className="flex items-center gap-1.5">
                  <Swatch color={ds.hostColor(session.host)} />
                  {session.host}
                </span>
                {session.start && <span>{new Date(session.start).toLocaleString()}</span>}
                <span className="font-mono select-all">{session.id}</span>
              </div>
            </div>
            <button ref={close} type="button" onClick={onClose} className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close transcript">
              <X className="size-4" />
            </button>
          </div>
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-6">
            <Stat label="Spend">{money(spendOf(mode)(session))}</Stat>
            <Stat label="Tokens">{compact(t.total)}</Stat>
            <Stat label="Cache hit">{hitLabel(hitRate(t))}</Stat>
            <Stat label="Requests">{count(session.requests)}</Stat>
            <Stat label="Tool calls">{count(session.tool_calls)}</Stat>
            <Stat label="Length">{formatDuration(duration(session))}</Stat>
          </dl>
          <div className="flex flex-col gap-1">
            <TokenMix tokens={t} className="h-2" />
            <div className="flex flex-wrap gap-x-3 text-[10px] text-muted-foreground">
              {(["cache_read", "cache_write", "input", "output"] as const).map((k) => (
                <span key={k} className="flex items-center gap-1">
                  <Swatch color={TOKEN_COLORS[k]} />
                  {TOKEN_LABELS[k]} {compact(t[k])}
                </span>
              ))}
              <span className="ml-auto truncate" title={session.models.join(", ")}>
                {session.models.join(", ")}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find in session" className="h-7 w-56 pl-7 text-xs" />
            </div>
            {toggle("thinking", "Thinking")}
            {toggle("context", "Context")}
            {toggle("expand", "Open tool calls")}
            {state.status === "ready" && (
              <span className="ml-auto text-[11px] text-muted-foreground" aria-live="polite">
                {query ? `${count(shown.length)} of ${count(turns.length)} turns` : `${count(turns.length)} turns`}
              </span>
            )}
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {state.status === "loading" && (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Reading session files
            </div>
          )}
          {state.status === "error" && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
              <FileWarning className="size-5" />
              {state.message}
            </div>
          )}
          {state.status === "ready" && (
            <>
              {/* Remount on "Open tool calls" so each call takes the new start state. */}
              <Turns key={String(options.expand)} turns={shown} options={options} />
              <footer className="mt-6 flex flex-col gap-1 border-t pt-3 text-[11px] text-muted-foreground">
                <p>Totals at the top come from usage.db. The numbers under each response come from the session file and are for display only.</p>
                {state.transcript.warnings.map((w) => (
                  <p key={w} className="text-warning">
                    {w}
                  </p>
                ))}
                <details>
                  <summary className="cursor-pointer hover:text-foreground">{state.transcript.files.length} source files</summary>
                  <ul className="mt-1 font-mono">
                    {state.transcript.files.map((f) => (
                      <li key={f.source + f.path} className="truncate">
                        {f.source}/{f.path} · {compact(f.bytes)}B
                      </li>
                    ))}
                  </ul>
                </details>
              </footer>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
