import { expect, test } from "nsh/test";
import { buildSpreads, rotatedAspect, spreadIndexOf, spreadLabel, visiblePageIndices, visualOrder } from "./spread";

const portrait = { width: 1000, height: 1500 };
const landscape = { width: 2000, height: 1400 };
const unknown = { width: 0, height: 0 };

test("single layout gives one spread per page", () => {
  const spreads = buildSpreads(4, [portrait, portrait, landscape, portrait], false, true);
  expect(spreads.map((s) => s.pages)).toEqual([[0], [1], [2], [3]]);
});

test("double layout keeps cover and wide pages alone", () => {
  const sizes = [portrait, portrait, portrait, landscape, portrait, portrait];
  const spreads = buildSpreads(6, sizes, true, true);
  expect(spreads.map((s) => s.pages)).toEqual([[0], [1, 2], [3], [4, 5]]);
});

test("double layout without cover-alone pairs from page 1", () => {
  const sizes = [unknown, unknown, unknown];
  const spreads = buildSpreads(3, sizes, true, false);
  expect(spreads.map((s) => s.pages)).toEqual([[0, 1], [2]]);
});

test("rtl places the first-read page on the right", () => {
  const spread = { id: 1, pages: [1, 2] };
  expect(visualOrder(spread, "ltr")).toEqual([1, 2]);
  expect(visualOrder(spread, "rtl")).toEqual([2, 1]);
});

test("spread lookup and labels", () => {
  const spreads = buildSpreads(5, [portrait, portrait, portrait, portrait, portrait], true, true);
  expect(spreadIndexOf(spreads, 2)).toBe(1);
  expect(spreadLabel(spreads[1])).toBe("2–3");
  expect(spreadLabel(spreads[0])).toBe("1");
});

test("spread offset shifts pairing by one page", () => {
  const sizes = [portrait, portrait, portrait, portrait, portrait, portrait];
  expect(buildSpreads(6, sizes, true, true, true).map((s) => s.pages)).toEqual([[0], [1], [2, 3], [4, 5]]);
  expect(buildSpreads(5, sizes, true, false, true).map((s) => s.pages)).toEqual([[0], [1, 2], [3, 4]]);
});

test("hidden pages are skipped and lookup snaps to an earlier spread", () => {
  const hidden = new Set([1, 3]);
  expect(visiblePageIndices(5, hidden)).toEqual([0, 2, 4]);
  const spreads = buildSpreads(5, [portrait, portrait, portrait, portrait, portrait], false, true, false, hidden);
  expect(spreads.map((s) => s.pages)).toEqual([[0], [2], [4]]);
  expect(spreadIndexOf(spreads, 3)).toBe(1);
});

test("a quarter turn swaps aspect and wide-page detection", () => {
  expect(rotatedAspect(portrait, 90, 1)).toBe(1.5);
  // Landscape pages become portrait when rotated 90° (and vice versa).
  const sizes = [landscape, landscape, portrait, portrait];
  expect(buildSpreads(4, sizes, true, false, false, undefined, 0).map((s) => s.pages)).toEqual([[0], [1], [2, 3]]);
  expect(buildSpreads(4, sizes, true, false, false, undefined, 90).map((s) => s.pages)).toEqual([[0, 1], [2], [3]]);
});

test("auto layout pairs only pages confirmed portrait", () => {
  const sizes = [portrait, unknown, unknown, portrait, portrait, landscape, portrait, portrait];
  expect(buildSpreads(8, sizes, "auto", true).map((s) => s.pages)).toEqual([[0], [1], [2], [3, 4], [5], [6, 7]]);
  expect(buildSpreads(8, sizes, "double", true).map((s) => s.pages)).toEqual([[0], [1, 2], [3, 4], [5], [6, 7]]);
});

test("auto layout adapts to the viewport aspect ratio", () => {
  const sizes = [portrait, portrait, portrait, portrait, landscape, portrait, portrait];
  // Wide landscape viewport (e.g. 1600×900): pairs portrait pages, wide page alone.
  expect(buildSpreads(7, sizes, "auto", true, false, undefined, 0, 16 / 9).map((s) => s.pages)).toEqual([
    [0],
    [1, 2],
    [3],
    [4],
    [5, 6],
  ]);
  // Narrow / portrait viewport (e.g. 700×900) or square (1.0): single page so
  // pages never shrink to half size.
  for (const aspect of [700 / 900, 1, 0]) {
    expect(buildSpreads(7, sizes, "auto", true, false, undefined, 0, aspect).map((s) => s.pages)).toEqual([
      [0],
      [1],
      [2],
      [3],
      [4],
      [5],
      [6],
    ]);
  }
  // Explicit double mode ignores the viewport and still pairs.
  expect(buildSpreads(7, sizes, "double", true, false, undefined, 0, 0.7).map((s) => s.pages)).toEqual([
    [0],
    [1, 2],
    [3],
    [4],
    [5, 6],
  ]);
});
