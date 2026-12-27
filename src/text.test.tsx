import { expect, test } from "nsh/test";
import {
  caretInLine,
  comparePositions,
  joinCopiedLines,
  normalizeRect,
  rectsIntersect,
  rotateNormRect,
  wordRangeAt,
} from "./text";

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

test("caretInLine picks the nearest character boundary", () => {
  const chars = ["a", "b", "c"].map((ch, i) => ({ ch, x: i * 0.1, y: 0.2, width: 0.1, height: 0.02 }));
  expect(caretInLine(chars, 3, 0.01, 0.21)).toEqual({ line: 3, offset: 0 });
  expect(caretInLine(chars, 3, 0.14, 0.21)).toEqual({ line: 3, offset: 1 });
  expect(caretInLine(chars, 3, 0.29, 0.21)).toEqual({ line: 3, offset: 3 });
  expect(caretInLine([], 0, 0.5, 0.5)).toBe(null);

  // Horizontal lines of narrow glyphs (taller than 1.5× their width, as Latin
  // letters are in normalized portrait-page space) still track x, not y.
  const narrow = ["l", "i", "t", "e"].map((ch, i) => ({ ch, x: 0.1 + i * 0.02, y: 0.4, width: 0.01, height: 0.03 }));
  expect(caretInLine(narrow, 0, 0.13, 0.401)).toEqual({ line: 0, offset: 2 });
  expect(caretInLine(narrow, 0, 0.17, 0.401)).toEqual({ line: 0, offset: 4 });

  // Vertical lines advance along y.
  const vert = ["縦", "書", "き"].map((ch, i) => ({ ch, x: 0.5, y: 0.1 + i * 0.04, width: 0.03, height: 0.03 }));
  expect(caretInLine(vert, 1, 0.51, 0.15)).toEqual({ line: 1, offset: 1 });
});

test("wordRangeAt expands Latin words and isolates single CJK glyphs", () => {
  expect(wordRangeAt("the quick fox", 5)).toEqual([4, 9]);
  expect(wordRangeAt("the quick fox", 3)).toEqual([3, 4]);
  expect(wordRangeAt("红楼梦", 1)).toEqual([1, 2]);
});

test("joinCopiedLines mends wrapped and hyphenated lines but keeps paragraph breaks", () => {
  expect(
    joinCopiedLines([
      { text: "a hyphen-", joinsNext: true },
      { text: "ated word", joinsNext: false },
      { text: "next para", joinsNext: true },
      { text: "wraps on", joinsNext: false },
    ]),
  ).toBe("a hyphenated word\nnext parawraps on");
});

test("comparePositions orders by line then offset", () => {
  expect(comparePositions({ line: 1, offset: 2 }, { line: 2, offset: 0 })).toBeLessThan(0);
  expect(comparePositions({ line: 2, offset: 5 }, { line: 2, offset: 1 })).toBeGreaterThan(0);
  expect(comparePositions({ line: 2, offset: 3 }, { line: 2, offset: 3 })).toBe(0);
});
