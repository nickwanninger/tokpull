import { normalizePath } from "./projects";
import type { SessionRow } from "./types";

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

export function recentSessions(rows: SessionRow[]) {
  return rows.map(session => {
    const folder = normalizePath(session.cwd);
    const name = folder.split("/").at(-1) || folder;
    const start = session.start ? Date.parse(session.start) : NaN;
    const date = Number.isFinite(start) ? start : Date.parse((session.first_date ?? "") + "T00:00:00");
    const search = [folder, session.cwd, session.branch, session.host, session.harness, session.id, ...session.models]
      .join(" ").toLowerCase();
    return {
      session, folder, name, search,
      date: Number.isFinite(date) ? day.format(date) : "Undated",
      time: Number.isFinite(start) ? time.format(start) : session.id.slice(0, 8),
      stamp: Number.isFinite(date) ? date : -Infinity,
    };
  }).sort((a, b) => b.stamp - a.stamp || a.session.id.localeCompare(b.session.id));
}

export function searchSessions(rows: ReturnType<typeof recentSessions>, query: string) {
  if (!query.trim()) return rows;
  const terms = query.toLowerCase().trim().split(/\s+/);
  return rows.filter(row => terms.every(term => row.search.includes(term)));
}
