import { expect, test } from "bun:test";
import { DEFAULT_FILTERS, pageHash, readPage } from "./state";

test("session URLs keep the source view and filters separate from the session ID", () => {
  const page = { ...DEFAULT_FILTERS, view: "projects" as const, host: "a&b", model: "model/1", session: { harness: "claude", id: "a/b#c?d" } };
  expect(readPage(pageHash(page))).toEqual(page);
  expect(readPage("#/sessions/pi/123").view).toBe("sessions");
  expect(readPage("#/sessions/pi/%ff").session).toBeUndefined();
  expect(pageHash(readPage("#view=sessions&host=one"))).toBe("#view=sessions&host=one");
});
