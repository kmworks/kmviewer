import { expect, test } from "nsh/test";
import { normalizeRect, rectsIntersect, rotateNormRect } from "./text";

const round = (r: { x: number; y: number; width: number; height: number }) => ({
  x: Math.round(r.x * 1e6) / 1e6,
  y: Math.round(r.y * 1e6) / 1e6,
  width: Math.round(r.width * 1e6) / 1e6,
  height: Math.round(r.height * 1e6) / 1e6,
});

test("rotateNormRect maps blocks through quarter turns", () => {
  const r = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
  expect(rotateNormRect(r, 0)).toEqual(r);
  expect(round(rotateNormRect(r, 90))).toEqual({ x: 0.4, y: 0.1, width: 0.4, height: 0.3 });
  expect(round(rotateNormRect(r, 180))).toEqual({ x: 0.6, y: 0.4, width: 0.3, height: 0.4 });
  expect(round(rotateNormRect(r, 270))).toEqual({ x: 0.2, y: 0.6, width: 0.4, height: 0.3 });
});

test("normalizeRect and rectsIntersect handle reversed drags and clamping", () => {
  const box = normalizeRect(0.8, 0.9, 0.2, -0.1);
  expect(round(box)).toEqual({ x: 0.2, y: 0, width: 0.6, height: 0.9 });
  expect(rectsIntersect(box, { x: 0.5, y: 0.5, width: 0.2, height: 0.2 })).toBe(true);
  expect(rectsIntersect(box, { x: 0.85, y: 0.5, width: 0.1, height: 0.1 })).toBe(false);
});
