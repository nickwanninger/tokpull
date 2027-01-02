import { expect, test } from "bun:test";
import {
  buildCalendarCells,
  buildHarnessSections,
  buildWindowCells,
  DEFAULT_COLLAPSED_HARNESSES,
  formatRangeBadge,
  gradientPosition,
  monthTicks,
  visibleWeekCount,
} from "./harness-activity";

test("buildHarnessSections pins Claude, Codex, and Antigravity first and computes streaks and shares", () => {
  const rows = [
    {
      harness: "hermes",
      date: "2026-01-01",
      spend: 30,
      input_tokens: 500,
      output_tokens: 500,
      cache_read_tokens: 4000,
      cache_write_tokens: 0,
      tokens: 5000,
      requests: 10,
      sessions: 1,
    },
    {
      harness: "antigravity",
      date: "2026-01-01",
      spend: 1,
      input_tokens: 10,
      output_tokens: 5,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      tokens: 15,
      requests: 1,
      sessions: 1,
    },
    {
      harness: "codex",
      date: "2026-01-01",
      spend: 12,
      input_tokens: 100,
      output_tokens: 50,
      cache_read_tokens: 200,
      cache_write_tokens: 0,
      tokens: 350,
      requests: 5,
      sessions: 1,
    },
    {
      harness: "claude",
      date: "2026-01-01",
      spend: 4,
      input_tokens: 100,
      output_tokens: 100,
      cache_read_tokens: 800,
      cache_write_tokens: 0,
      tokens: 1000,
      requests: 2,
      sessions: 1,
    },
    {
      harness: "claude",
      date: "2026-01-02",
      spend: 6,
      input_tokens: 50,
      output_tokens: 50,
      cache_read_tokens: 400,
      cache_write_tokens: 0,
      tokens: 500,
      requests: 4,
      sessions: 1,
    },
    {
      harness: "claude",
      date: "2026-01-04",
      spend: 2,
      input_tokens: 10,
      output_tokens: 10,
      cache_read_tokens: 130,
      cache_write_tokens: 0,
      tokens: 150,
      requests: 1,
      sessions: 1,
    },
    {
      harness: "pi",
      date: "2026-01-01",
      spend: 2,
      input_tokens: 50,
      output_tokens: 50,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      tokens: 100,
      requests: 1,
      sessions: 1,
    },
  ];
  const rangeDates = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"];
  const sessions = { claude: 2, codex: 1, antigravity: 1, hermes: 1, pi: 1 };

  const byTokens = buildHarnessSections(rows, sessions, rangeDates, "tokens");
  // Claude, Codex, Antigravity stay pinned in order; remaining harnesses sort by active metric.
  expect(byTokens.harnesses.map((h) => [h.key, h.label])).toEqual([
    ["claude", "Claude Code"],
    ["codex", "Codex"],
    ["antigravity", "Antigravity"],
    ["hermes", "Hermes"],
    ["pi", "Pi"],
  ]);
  expect(byTokens.all.tokens).toBe(7115);
  expect(byTokens.all.activeDays).toBe(3);
  expect(byTokens.all.longestStreak).toBe(2);
  expect(byTokens.all.peak).toEqual({ date: "2026-01-01", value: 6465 });
  expect(byTokens.all.sessions).toBe(6);
  expect(DEFAULT_COLLAPSED_HARNESSES).toEqual({ hermes: true });

  const claude = byTokens.harnesses[0];
  expect(claude.prompt).toBe(1490);
  expect(claude.output).toBe(160);
  expect(claude.share).toBeCloseTo((1650 / 7115) * 100, 5);
  expect(claude.longestStreak).toBe(2);
  expect(claude.peak).toEqual({ date: "2026-01-01", value: 1000 });
});

test("monthTicks avoids overlapping adjacent partial start month and labels multi-year boundaries", () => {
  const shortStart = buildCalendarCells("2026-01-29", "2026-03-10");
  expect(monthTicks(shortStart).map((t) => t.label)).toEqual(["Feb", "Mar"]);

  const multiYear = buildCalendarCells("2025-11-01", "2026-02-15");
  expect(monthTicks(multiYear).map((t) => t.label)).toEqual(["Nov '25", "Dec", "Jan '26", "Feb"]);

  expect(formatRangeBadge("2026-01-01", "2026-12-31")).toBe("Jan – Dec 2026");
  expect(formatRangeBadge("2025-11-01", "2026-02-15")).toBe("Nov 2025 – Feb 2026");
});

test("buildWindowCells fills a fixed Monday-start week window from available width", () => {
  expect(visibleWeekCount(800)).toBe(55);
  expect(visibleWeekCount(120)).toBe(12);

  // 2027-01-02 is Saturday (row 5); 53 weeks starts on Monday 52 weeks earlier (2025-12-29).
  const cells = buildWindowCells("2027-01-02", 53);
  expect(cells[0]).toEqual({ date: "2025-12-29", col: 0, row: 0 });
  expect(cells.at(-1)).toEqual({ date: "2027-01-02", col: 52, row: 5 });
});

test("gradientPosition maps zero, min, median, and max values across the scale", () => {
  expect(gradientPosition([10, 20, 30, 40, 50], 0)).toBe(3);
  expect(gradientPosition([10, 20, 30, 40, 50], 10)).toBe(16);
  expect(gradientPosition([10, 20, 30, 40, 50], 30)).toBe(57);
  expect(gradientPosition([10, 20, 30, 40, 50], 50)).toBe(98);
  expect(gradientPosition([42], 42)).toBe(98);
});
