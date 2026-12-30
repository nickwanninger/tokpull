import { expect, test } from "bun:test";
import { nextZoom, savedZoom } from "./zoom";

const command = (key: string) => ({ key, metaKey: true, ctrlKey: false, altKey: false, isComposing: false });

test("Command changes the zoom and resets it", () => {
  expect(nextZoom(100, command("+"))).toBe(110);
  expect(nextZoom(100, command("="))).toBe(110);
  expect(nextZoom(100, command("-"))).toBe(90);
  expect(nextZoom(150, command("0"))).toBe(100);
  expect(nextZoom(200, command("+"))).toBe(200);
  expect(nextZoom(50, command("-"))).toBe(50);
});

test("leave typing and other shortcuts alone", () => {
  expect(nextZoom(100, { ...command("="), metaKey: false })).toBeUndefined();
  expect(nextZoom(100, { ...command("+"), altKey: true })).toBeUndefined();
  expect(nextZoom(100, command("1"))).toBeUndefined();
});

test("restore a saved zoom level or use the default", () => {
  expect(savedZoom(String(nextZoom(120, command("+"))))).toBe(130);
  for (const value of [null, "bad", "0", "250"]) expect(savedZoom(value)).toBe(100);
});
