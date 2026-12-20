import { expect, test } from "nsh/test";
import { buildSpreads, spreadIndexOf, spreadLabel, visualOrder } from "./spread";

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
