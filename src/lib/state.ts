import { useEffect, useState } from "react";
import { VIEWS, type Breakdown, type CostMode, type Filters, type Grain, type Payer, type View } from "./aggregate";

export const DEFAULT_FILTERS: Filters = {
  view: "overview",
  from: "",
  to: "",
  host: "",
  harness: "",
  model: "",
  cost: "combined",
  undated: true,
  grain: "month",
  breakdown: "model",
  payer: "self",
  index: "intelligence",
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const pick = <T extends string>(value: string | null, options: readonly T[], fallback: T): T =>
  options.includes(value as T) ? (value as T) : fallback;

type SessionRoute = { harness: string; id: string };
type Page = Filters & { session?: SessionRoute };

export function readPage(hash: string): Page {
  const match = /^#\/sessions\/([^/?]+)\/([^/?]+)(?:\?(.*))?$/.exec(hash);
  let session: SessionRoute | undefined;
  if (match) {
    try {
      session = { harness: decodeURIComponent(match[1]), id: decodeURIComponent(match[2]) };
    } catch {
      return { ...DEFAULT_FILTERS, view: "sessions" };
    }
  }
  const p = new URLSearchParams(match ? match[3] : hash.slice(1));
  const date = (k: string) => (DATE.test(p.get(k) ?? "") ? p.get(k)! : "");
  return {
    session,
    view: pick<View>(p.get("view"), VIEWS, session ? "sessions" : "overview"),
    from: date("from"),
    to: date("to"),
    host: p.get("host") ?? "",
    harness: p.get("harness") ?? "",
    model: p.get("model") ?? "",
    cost: pick<CostMode>(p.get("cost"), ["combined", "recorded", "estimated"], "combined"),
    undated: p.get("undated") !== "0",
    grain: pick<Grain>(p.get("grain"), ["day", "week", "month"], "month"),
    breakdown: pick<Breakdown>(p.get("by"), ["model", "harness", "host"], "model"),
    payer: pick<Payer>(p.get("payer"), ["self", "work", "all"], "self"),
    // The view checks the id against the summary and falls back.
    index: /^[a-z]+$/.test(p.get("index") ?? "") ? p.get("index")! : "intelligence",
  };
}

export function pageHash(f: Page) {
  const p = new URLSearchParams();
  if (f.view !== "overview") p.set("view", f.view);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (f.host) p.set("host", f.host);
  if (f.harness) p.set("harness", f.harness);
  if (f.model) p.set("model", f.model);
  if (f.cost !== "combined") p.set("cost", f.cost);
  if (!f.undated) p.set("undated", "0");
  if (f.grain !== "month") p.set("grain", f.grain);
  if (f.breakdown !== "model") p.set("by", f.breakdown);
  if (f.payer !== "self") p.set("payer", f.payer);
  if (f.index !== "intelligence") p.set("index", f.index);
  if (f.session) {
    const { harness, id } = f.session;
    return `#/sessions/${encodeURIComponent(harness)}/${encodeURIComponent(id)}?${p}`;
  }
  return p.size ? `#${p}` : "";
}

export function openSession({ harness, id }: SessionRoute) {
  const page = readPage(location.hash);
  const next = pageHash({ ...page, session: { harness, id } });
  // Keep Back one step from the source list across session switches.
  if (page.session) history.replaceState(history.state, "", next);
  else history.pushState({ fromList: true }, "", next);
  window.dispatchEvent(new Event("popstate"));
}

function write(f: Page) {
  const hash = pageHash(f);
  if (hash === location.hash) return;
  try {
    history.replaceState(history.state, "", hash || location.pathname + location.search);
  } catch (error) {
    // WebKit can reject frequent URL updates. The active filters stay in React state.
    if (!(error instanceof DOMException) || !["SecurityError", "QuotaExceededError"].includes(error.name)) throw error;
  }
}

export type Update = (patch: Partial<Filters>) => void;

/** Filter and view state that persists in the URL hash. */
export function useFilters() {
  const [filters, setFilters] = useState<Page>(() => readPage(location.hash));
  useEffect(() => write(filters), [filters]);
  useEffect(() => {
    const onHash = () => setFilters(readPage(location.hash));
    addEventListener("hashchange", onHash);
    addEventListener("popstate", onHash);
    return () => {
      removeEventListener("hashchange", onHash);
      removeEventListener("popstate", onHash);
    };
  }, []);
  const update: Update = (patch) => setFilters((f) => ({ ...f, ...patch, session: undefined }));
  const reset = () => setFilters((f) => ({ ...DEFAULT_FILTERS, view: f.view }));
  return [filters, update, reset] as const;
}
