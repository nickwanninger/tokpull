/**
 * Claude and Pi store a session as a tree: each record names its parent. A
 * rewind or fork adds a second child. The view shows one path, from the root
 * to the newest message, and marks where other paths split off.
 */
export interface TreePath<T> {
  path: T[];
  /** Record ID on the path → number of other paths that start there. */
  splits: Map<string, number>;
}

export function newestPath<T>(
  nodes: T[],
  id: (n: T) => string | undefined,
  parents: (n: T) => (string | undefined)[],
  isMessage: (n: T) => boolean,
  time: (n: T) => string,
): TreePath<T> {
  const byId = new Map<string, T>();
  const children = new Map<string, number>();
  for (const n of nodes) {
    const key = id(n);
    if (key && !byId.has(key)) byId.set(key, n);
  }
  for (const n of byId.values()) {
    const parent = parents(n)[0];
    if (parent) children.set(parent, (children.get(parent) ?? 0) + 1);
  }
  let leaf: T | undefined;
  for (const n of byId.values()) {
    // Later records win ties, so file order breaks equal times.
    if (isMessage(n) && (!leaf || time(n) >= time(leaf))) leaf = n;
  }
  const path: T[] = [];
  const seen = new Set<string>();
  for (let n = leaf; n; ) {
    const key = id(n)!;
    if (seen.has(key)) break;
    seen.add(key);
    path.push(n);
    n = parents(n).map((p) => (p ? byId.get(p) : undefined)).find(Boolean);
  }
  path.reverse();
  const splits = new Map<string, number>();
  for (const n of path) {
    const count = children.get(id(n)!) ?? 0;
    if (count > 1) splits.set(id(n)!, count - 1);
  }
  return { path, splits };
}
