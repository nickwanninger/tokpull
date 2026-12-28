import { expect, test } from "bun:test";
import { fullWindowValue, limitSegments, limitWindows, windowValues, type LimitSample } from "./limits";

const sample = (t: number, used: number, reset: number | null, kind: "5h" | "weekly" = "weekly"): LimitSample => ({
  t, used, reset, minutes: kind === "weekly" ? 10080 : 300, kind,
});

test("use holds until the reset, then drops to zero", () => {
  const segments = limitSegments([sample(0, 10, 100), sample(200, 20, 300)], 0, 400);
  expect(segments).toEqual([[0, 100, 10], [100, 200, 0], [200, 300, 20], [300, 400, 0]]);
});

test("windows group jittered resets and mark early restarts", () => {
  const H = 3600000;
  const windows = limitWindows([sample(0, 5, 100 * H), sample(1, 30, 100 * H + 60000), sample(50 * H, 7, 220 * H)], "weekly");
  expect(windows.length).toBe(2);
  expect(windows[0].peak).toBe(30);
  expect(windows[0].samples).toBe(2);
  expect(windows[0].endedEarly).toBe(50 * H);
});

test("window value counts spend inside the window and scales it to 100%", () => {
  const H = 3600000;
  const D = 24 * H;
  const windows = limitWindows([sample(0, 0, 8 * D), sample(1, 25, 9 * D), sample(2 * D, 10, 11 * D)], "weekly");
  // The 0% window is skipped. The 25% window runs from day 2 to day 4, where the next window starts.
  const hours = [
    { t: 2 * D - H / 2, spend: 2 }, // half inside the first window
    { t: 3 * D, spend: 4 },
    { t: 4 * D, spend: 6 }, // second window
    { t: 20 * D, spend: 100 }, // after now
  ];
  const values = windowValues(windows, hours, 10 * D);
  expect(values.map((v) => [v.start / D, v.end / D, v.spend, v.full])).toEqual([
    [2, 4, 5, 20],
    [4, 10, 6, 60],
  ]);
  expect(fullWindowValue(values)).toBe(((5 + 6) / 35) * 100);
  expect(fullWindowValue([])).toBeNull();
});
