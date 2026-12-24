import { expect, test } from "nsh/test";
import { keepPageSet, PRELOAD_WINDOWS, preloadWindow, prioritizedPageWindow } from "./preload";

const pages = Array.from({ length: 20 }, (_, i) => i);

test("preload windows match KMReader reach and keep margins", () => {
  expect(preloadWindow("lowMemory")).toEqual({ before: 1, after: 3, keepBefore: 1, keepAfter: 3 });
  expect(preloadWindow("balanced")).toEqual({ before: 3, after: 5, keepBefore: 5, keepAfter: 7 });
  expect(preloadWindow("fastTurns")).toEqual({ before: 5, after: 7, keepBefore: 7, keepAfter: 9 });
  for (const w of Object.values(PRELOAD_WINDOWS)) {
    expect(w.keepBefore >= w.before).toBe(true);
    expect(w.keepAfter >= w.after).toBe(true);
  }
});

test("prioritized window warms current, then forward, then backward", () => {
  expect(prioritizedPageWindow(10, pages, PRELOAD_WINDOWS.lowMemory)).toEqual([10, 11, 12, 13, 9]);
  expect(prioritizedPageWindow(0, pages, PRELOAD_WINDOWS.balanced)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(prioritizedPageWindow(19, pages, PRELOAD_WINDOWS.lowMemory)).toEqual([19, 18]);
});

test("hidden pages are skipped in the warm window", () => {
  const visible = [0, 2, 4, 5, 8];
  expect(prioritizedPageWindow(4, visible, { before: 1, after: 2 })).toEqual([4, 5, 8, 2]);
  expect([...keepPageSet(4, visible, PRELOAD_WINDOWS.lowMemory)].sort((a, b) => a - b)).toEqual([2, 4, 5, 8]);
});
