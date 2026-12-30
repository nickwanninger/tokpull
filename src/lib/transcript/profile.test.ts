import { expect, test } from "bun:test";
import { claudeTranscript } from "./claude";
import { activityLabel, groupTurns, profile, type ResponseTurn } from "./profile";
import type { Turn } from "./types";

function claudeMessage(content: string) {
  const user = { type: "user", uuid: "u", parentUuid: null, message: { content } };
  return claudeTranscript([{ path: "test.jsonl", text: JSON.stringify(user) }]).turns;
}

test("Claude context stays available beside the original prompt", () => {
  const turns = claudeMessage("<system-reminder>setup</system-reminder>\nReview <item>one</item>\n<command-name>/clear</command-name>");
  expect(groupTurns(turns, false)).toEqual([[expect.objectContaining({ blocks: [{ type: "text", text: "Review <item>one</item>" }] })]]);
  expect(groupTurns(turns, true)).toHaveLength(3);
  expect(groupTurns(claudeMessage("<system-reminder>unfinished"), false)).toHaveLength(1);
  const example = claudeMessage("```xml\n<system-reminder>example</system-reminder>\n```");
  expect(example).toHaveLength(1);
  expect(groupTurns(example, false)).toHaveLength(1);
});

const response: ResponseTurn = {
  kind: "assistant", key: "a", model: "alias", blocks: [],
  usage: { input: 10, cache_read: 80, cache_write: 10, output: 5 },
};
const tools: ResponseTurn = {
  ...response,
  blocks: [
    { type: "tool", id: "1", name: "Read", input: {}, result: { error: true, text: "missing", images: [] } },
    { type: "tool", id: "2", name: "Agent", input: {}, agent: [{ ...response, key: "child" }] },
  ],
};

test("activity groups keep each response and stop at prose and events", () => {
  const turns: Turn[] = [tools, { ...response, key: "b" }, { ...response, key: "c", blocks: [{ type: "text", text: "Done" }] },
    { kind: "event", key: "e", label: "Context compacted" }, { ...response, key: "d" }];
  expect(groupTurns(turns, false).map(g => g.length)).toEqual([2, 1, 1, 1]);
  expect(activityLabel(tools.blocks)).toEqual({ label: "1 read, 1 subagent", failures: 1 });
  expect(profile(turns).map(p => p.compacted)).toEqual([false, false, false, true]);
});

test("the profile uses prompt size, resolves aliases, and separates subagent cost", () => {
  const [p] = profile([tools], {
    usage_matches: { alias: "model" },
    models: [{ id: "model", release_date: null, overridden: false, services: { standard: [
      { minimum_context: 0, rates: [1, 1, 1, 1], cache_write_1h: null },
      { minimum_context: 100, rates: [2, 5, 1, null], cache_write_1h: null },
    ] } }],
  });
  expect(p).toMatchObject({ prompt: 100, output: 5, cache: .8, tools: 2, failures: 1, resultSize: 7, agents: 1,
    cost: 145 / 1_000_000, agentCost: 145 / 1_000_000 });
});

test("missing prices stay unknown and recorded zero is valid", () => {
  const points = profile([tools, { ...response, usage: { ...response.usage!, cost: 0 } }, { ...response, usage: undefined }]);
  expect(points.map(p => p.cost)).toEqual([null, 0, null]);
  expect(points[0].agentCost).toBeNull();
  expect(points[2].cache).toBeNull();
});
