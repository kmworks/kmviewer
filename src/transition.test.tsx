import { expect, test } from "nsh/test";
import {
  deckSlotRole,
  deckSlotSpread,
  exitDirection,
  nextCenterSlot,
  panSlotSpecs,
  refreshSweepMask,
  transitionFrame,
} from "./transition";

test("exit direction follows reading order and RTL", () => {
  expect(exitDirection(1, "ltr")).toBe(-1);
  expect(exitDirection(-1, "ltr")).toBe(1);
  expect(exitDirection(1, "rtl")).toBe(1);
  expect(exitDirection(-1, "rtl")).toBe(-1);
});

test("cover forward slides the outgoing page over a stationary next page", () => {
  const mid = transitionFrame("cover", 1, "ltr", 0.5, 1000);
  expect(mid.fromX).toBe(-500);
  expect(mid.toX).toBe(0);
  expect(mid.fromZ > mid.toZ).toBe(true);
  expect(mid.fromElevated).toBe(true);
  expect(mid.toElevated).toBe(false);
});

test("cover backward slides the previous page in over the current page", () => {
  const start = transitionFrame("cover", -1, "ltr", 0, 1000);
  const end = transitionFrame("cover", -1, "ltr", 1, 1000);
  expect(start.toX).toBe(-1000);
  expect(end.toX).toBe(0);
  expect(start.fromX).toBe(0);
  expect(start.toZ > start.fromZ).toBe(true);
  expect(start.toElevated).toBe(true);
});

test("scroll moves both pages together in reading direction", () => {
  const mid = transitionFrame("scroll", 1, "rtl", 0.25, 800);
  // RTL forward exits to the right; incoming enters from the left.
  expect(mid.fromX).toBe(200);
  expect(mid.toX).toBe(-600);
});

test("fade cross-fades in place and refresh sweeps a mask from the incoming edge", () => {
  const fade = transitionFrame("fade", 1, "ltr", 0.4, 1000);
  expect(fade.fromX).toBe(0);
  expect(fade.toX).toBe(0);
  expect(Math.round(fade.toOpacity * 100)).toBe(40);

  const ltrForward = transitionFrame("refresh", 1, "ltr", 0.5, 1000);
  expect(ltrForward.toMask?.startsWith("linear-gradient(to left,")).toBe(true);
  const rtlForward = transitionFrame("refresh", 1, "rtl", 0.5, 1000);
  expect(rtlForward.toMask?.startsWith("linear-gradient(to right,")).toBe(true);
});

test("refresh sweep mask keeps a constant stop count for native mask-image transitions", () => {
  const count = (s: string) => s.split(",").length;
  const a = refreshSweepMask("to left", 0);
  const b = refreshSweepMask("to left", 0.5);
  const c = refreshSweepMask("to left", 1);
  expect(count(a)).toBe(count(b));
  expect(count(b)).toBe(count(c));
  // Fully hidden at 0, fully opaque at 1.
  expect(a.includes("transparent 0%")).toBe(true);
  expect(c.includes("#000 100%")).toBe(true);
});

test("pan slot bindings track drag direction and rubber-band at boundaries", () => {
  // LTR Cover: dragging left moves front off-screen; dragging right pulls prev in.
  const cover = panSlotSpecs("cover", "ltr", 1000, 160, true, true);
  expect(cover.front.x).toEqual([-1000, 0, 0]);
  expect(cover.next.x).toEqual([0, 0, 0]);
  expect(cover.prev.x).toEqual([-1000, -1000, 0]);

  // At the last page (no next), forward drag rubber-bands at 0.2×.
  const lastPage = panSlotSpecs("cover", "ltr", 1000, 160, true, false);
  expect(lastPage.front.x).toEqual([-200, 0, 0]);

  // RTL Scroll: next enters from the left, prev from the right.
  const scroll = panSlotSpecs("scroll", "rtl", 1000, 160, true, true);
  expect(scroll.next.x).toEqual([-2000, -1000, 0]);
  expect(scroll.prev.x).toEqual([0, 1000, 2000]);

  // Refresh wrappers sit off-screen at rest and reach 0 at full drag.
  const refresh = panSlotSpecs("refresh", "ltr", 1000, 160, true, true);
  expect(refresh.next.x).toEqual([0, 1160, 1160]);
  expect(refresh.prev.x).toEqual([-1160, -1160, 0]);
  expect(refresh.next.refresh?.anchor).toBe("right");
});

test("committed turns promote the incoming slot in place without remounting it", () => {
  // At rest on spread 5 with slot 0 in front.
  expect([0, 1, 2].map((s) => deckSlotSpread(s, 0, 5, null))).toEqual([5, 6, 4]);

  // Forward turn: no slot changes spread while animating.
  const fwd = { from: 5, to: 6, delta: 1 as const };
  expect([0, 1, 2].map((s) => deckSlotSpread(s, 0, 6, fwd))).toEqual([5, 6, 4]);

  // Finishing rotates center to slot 1: slots 0 and 1 keep their spreads (no
  // remount of the visible page), and only off-screen slot 2 loads spread 7.
  const afterFwd = nextCenterSlot(0, 1);
  expect(afterFwd).toBe(1);
  expect(deckSlotRole(1, afterFwd)).toBe("front");
  expect([0, 1, 2].map((s) => deckSlotSpread(s, afterFwd, 6, null))).toEqual([5, 6, 7]);

  // Backward turn from there likewise keeps outgoing (slot 1) and incoming
  // (slot 0) mounted and recycles only slot 2.
  const bwd = { from: 6, to: 5, delta: -1 as const };
  expect([0, 1, 2].map((s) => deckSlotSpread(s, afterFwd, 5, bwd))).toEqual([5, 6, 7]);
  const afterBwd = nextCenterSlot(afterFwd, -1);
  expect(afterBwd).toBe(0);
  expect([0, 1, 2].map((s) => deckSlotSpread(s, afterBwd, 5, null))).toEqual([5, 6, 4]);

  // A cancelled drag does not rotate center, so every slot stays as it was.
  expect([0, 1, 2].map((s) => deckSlotSpread(s, 0, 5, null))).toEqual([5, 6, 4]);
});
