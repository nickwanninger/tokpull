import type { Project } from "@/lib/projects";

export type Metric = "spend" | "tokens" | "sessions" | "requests";

export type Selection =
  | { kind: "project"; key: string }
  | { kind: "folder"; host: string; path: string }
  | { kind: "host"; host: string }
  | { kind: "model"; model: string };

export const metricOf = (p: Project, m: Metric) =>
  m === "spend" ? p.spend : m === "tokens" ? p.tokens : m === "sessions" ? p.sessions.length : p.requests;

export const sameSelection = (a: Selection | null, b: Selection | null) => JSON.stringify(a) === JSON.stringify(b);

/** Does a project fall under the selection? */
export function selects(s: Selection | null, p: Project, merge: boolean): boolean {
  if (!s) return true;
  if (s.kind === "project") return p.key === s.key;
  if (s.kind === "host") return p.hosts.includes(s.host);
  if (s.kind === "model") return p.models.has(s.model);
  const under = p.path === s.path || p.path.startsWith(s.path.endsWith("/") ? s.path : s.path + "/");
  return under && (merge || p.hosts.includes(s.host));
}
