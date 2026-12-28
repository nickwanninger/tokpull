import { expect, test } from "bun:test";
import { buildProjects, buildTree, normalizePath, TEMP } from "./projects";
import type { SessionRow } from "./types";

const session = (patch: Partial<SessionRow>): SessionRow => ({
  id: "s",
  harness: "claude",
  host: "local",
  sources: [],
  cwd: null,
  branch: null,
  start: null,
  end: null,
  first_date: "2026-01-01",
  last_date: "2026-01-01",
  models: ["m"],
  recorded_cost_usd: 1,
  priced_estimate_usd: 0,
  tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 10 },
  requests: 1,
  tool_calls: 0,
  unpriced_observations: 0,
  verification_observations: 0,
  ...patch,
});

test("paths share home and temp names across hosts", () => {
  expect(normalizePath("/Users/nick/dev/app/")).toBe("~/dev/app");
  expect(normalizePath("/home/nick/dev/app")).toBe("~/dev/app");
  expect(normalizePath("/private/tmp/x/y")).toBe(TEMP);
  expect(normalizePath("/var/folders/ab/T/z")).toBe(TEMP);
  expect(normalizePath("/tank/nick/thesis")).toBe("/tank/nick/thesis");
});

test("projects split by host unless merged", () => {
  const sessions = [
    session({ id: "a", host: "local", cwd: "/Users/nick/dev/app" }),
    session({ id: "b", host: "remote", cwd: "/home/nick/dev/app", recorded_cost_usd: 2 }),
  ];
  expect(buildProjects(sessions, "combined", false).length).toBe(2);
  const merged = buildProjects(sessions, "combined", true);
  expect(merged.length).toBe(1);
  expect(merged[0].spend).toBe(3);
  expect(merged[0].hosts).toEqual(["local", "remote"]);
});

test("tree merges single-child folder chains", () => {
  const projects = buildProjects(
    [session({ id: "a", cwd: "/Users/nick/dev/app" }), session({ id: "b", cwd: "/Users/nick/dev/lib" })],
    "combined",
    false,
  );
  const tree = buildTree(projects, false);
  const host = tree.children[0];
  expect(host.name).toBe("local");
  expect(host.children.map((c) => c.name)).toEqual(["~/dev"]);
  expect(host.children[0].children.map((c) => c.name).sort()).toEqual(["app", "lib"]);
  expect(host.children[0].children[0].project).toBeDefined();
});
