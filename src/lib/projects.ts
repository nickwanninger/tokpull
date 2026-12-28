import type { CostMode } from "./aggregate";
import { spendOf } from "./aggregate";
import type { SessionRow } from "./types";

export const TEMP = "(temp)";
export const NO_FOLDER = "(no folder)";

/** Shared display path: home folders become ~, temp folders collapse. */
export function normalizePath(cwd: string | null): string {
  if (!cwd) return NO_FOLDER;
  let path = cwd.replace(/\/+$/, "") || "/";
  if (/^(\/private)?\/(tmp|var\/folders)(\/|$)/.test(path)) return TEMP;
  path = path.replace(/^\/(Users|home)\/[^/]+/, "~");
  return path;
}

export interface Project {
  key: string;
  path: string;
  hosts: string[];
  sessions: SessionRow[];
  spend: number;
  recorded: number;
  estimated: number;
  tokens: number;
  requests: number;
  tools: number;
  first: string | null;
  last: string | null;
  /** Spend per model and per harness. */
  models: Map<string, number>;
  harnesses: Map<string, number>;
  branches: string[];
}

export const projectKey = (host: string, path: string, merge: boolean) => (merge ? path : `${host}\u0000${path}`);

export function buildProjects(sessions: SessionRow[], mode: CostMode, merge: boolean): Project[] {
  const spend = spendOf(mode);
  const by = new Map<string, Project>();
  for (const s of sessions) {
    const path = normalizePath(s.cwd);
    const key = projectKey(s.host, path, merge);
    let p = by.get(key);
    if (!p) {
      p = {
        key, path, hosts: [], sessions: [], spend: 0, recorded: 0, estimated: 0, tokens: 0, requests: 0, tools: 0,
        first: null, last: null, models: new Map(), harnesses: new Map(), branches: [],
      };
      by.set(key, p);
    }
    const value = spend(s);
    p.sessions.push(s);
    if (!p.hosts.includes(s.host)) p.hosts.push(s.host);
    if (s.branch && !p.branches.includes(s.branch)) p.branches.push(s.branch);
    p.spend += value;
    p.recorded += s.recorded_cost_usd;
    p.estimated += s.priced_estimate_usd;
    p.tokens += s.tokens.total;
    p.requests += s.requests;
    p.tools += s.tool_calls;
    if (s.first_date && (!p.first || s.first_date < p.first)) p.first = s.first_date;
    if (s.last_date && (!p.last || s.last_date > p.last)) p.last = s.last_date;
    p.harnesses.set(s.harness, (p.harnesses.get(s.harness) ?? 0) + value);
    // A session's spend is split evenly between its models; sessions do not record a per-model split.
    for (const m of s.models) p.models.set(m, (p.models.get(m) ?? 0) + value / s.models.length);
  }
  return [...by.values()];
}

export const topEntry = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";

/** Folder tree: root → host → path segments, with single-child chains merged. */
export interface TreeNode {
  id: string;
  name: string;
  kind: "root" | "host" | "folder";
  host: string;
  path: string;
  project?: Project;
  children: TreeNode[];
}

function segments(path: string): string[] {
  if (path === TEMP || path === NO_FOLDER) return [path];
  if (path.startsWith("~")) return ["~", ...path.slice(1).split("/").filter(Boolean)];
  return ["/", ...path.split("/").filter(Boolean)];
}

const join = (parent: string, name: string) =>
  parent === "" ? name : parent === "/" ? "/" + name : `${parent}/${name}`;

export function buildTree(projects: Project[], merge: boolean): TreeNode {
  const root: TreeNode = { id: "root", name: "All", kind: "root", host: "", path: "", children: [] };
  const child = (node: TreeNode, name: string, make: () => TreeNode) => {
    let c = node.children.find((n) => n.name === name);
    if (!c) node.children.push((c = make()));
    return c;
  };
  for (const p of projects) {
    const host = merge ? "" : p.hosts[0];
    let node = merge
      ? root
      : child(root, host, () => ({ id: `h:${host}`, name: host, kind: "host", host, path: "", children: [] }));
    let path = "";
    for (const seg of segments(p.path)) {
      path = seg === "~" || seg === "/" || seg === TEMP || seg === NO_FOLDER ? seg : join(path, seg);
      const at = path;
      node = child(node, seg, () => ({ id: `${host}\u0000${at}`, name: seg, kind: "folder", host, path: at, children: [] }));
    }
    node.project = p;
  }
  const compress = (n: TreeNode): TreeNode => {
    n.children = n.children.map(compress);
    while (n.kind === "folder" && !n.project && n.children.length === 1 && n.children[0].kind === "folder") {
      const c = n.children[0];
      const name = n.name === "/" ? "/" + c.name : n.name === "~" ? "~/" + c.name : `${n.name}/${c.name}`;
      Object.assign(n, { ...c, name });
    }
    return n;
  };
  return compress(root);
}
