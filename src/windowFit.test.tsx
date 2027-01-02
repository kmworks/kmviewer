import { expect, test } from "nsh/test";
import { fitWindowToBook, targetContentAspect } from "./windowFit";

const WORK_AREA = { origin: { x: 0, y: 25 }, size: { width: 1512, height: 920 } };
const MIN_CONTENT = { width: 560, height: 420 };
const NO_CHROME = { width: 0, height: 0 };

function expectClose(actual: number | null, expected: number) {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual! - expected) < 1e-6).toBe(true);
}

test("targetContentAspect sizes portrait pages for spreads in Auto/Double and single pages otherwise", () => {
  // 800×1200 portrait page (aspect 2/3).
  expectClose(targetContentAspect(800, 1200, 0, "auto"), 4 / 3);
  expectClose(targetContentAspect(800, 1200, 0, "double"), 4 / 3);
  expectClose(targetContentAspect(800, 1200, 0, "single"), 2 / 3);
  expectClose(targetContentAspect(800, 1200, 0, "continuous"), 2 / 3);

  // A quarter turn swaps width and height.
  expectClose(targetContentAspect(800, 1200, 90, "single"), 1.5);
  expectClose(targetContentAspect(800, 1200, 270, "auto"), 1.5);

  // Wide pages never double up.
  expectClose(targetContentAspect(1600, 1000, 0, "auto"), 1.6);
  expectClose(targetContentAspect(1600, 1000, 0, "double"), 1.6);

  // Unknown sizes and extreme aspects.
  expect(targetContentAspect(0, 1200, 0, "auto")).toBeNull();
  expect(targetContentAspect(100, 4000, 0, "single")).toBe(0.45);
  expect(targetContentAspect(5000, 800, 0, "auto")).toBe(2.4);
});

test("fitWindowToBook fits a portrait comic spread into the work area", () => {
  const next = fitWindowToBook({
    pageWidth: 800,
    pageHeight: 1200,
    rotation: 0,
    layout: "auto",
    workArea: WORK_AREA,
    windowBounds: { origin: { x: 400, y: 100 }, size: { width: 640, height: 480 } },
    chrome: NO_CHROME,
    minContent: MIN_CONTENT,
  });
  expect(next).not.toBeNull();
  // Height fills 88% of the work area; width matches the 4:3 spread aspect.
  expect(next!.size.height).toBe(Math.round(920 * 0.88));
  expect(next!.size.width).toBe(Math.round(920 * 0.88 * (4 / 3)));
  // Stays inside the work area.
  expect(next!.origin.y).toBeGreaterThanOrEqual(WORK_AREA.origin.y);
  expect(next!.origin.x).toBeGreaterThanOrEqual(WORK_AREA.origin.x);
  expect(next!.origin.x + next!.size.width).toBeLessThanOrEqual(WORK_AREA.size.width);
  expect(next!.origin.y + next!.size.height).toBeLessThanOrEqual(WORK_AREA.origin.y + WORK_AREA.size.height);
});

test("fitWindowToBook accounts for Windows/Linux frame borders around the content area", () => {
  // Win32-style invisible resize borders: 14pt horizontally, 7pt at the bottom.
  const chrome = { width: 14, height: 7 };
  const next = fitWindowToBook({
    pageWidth: 612,
    pageHeight: 792,
    rotation: 0,
    layout: "single",
    workArea: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1032 } },
    windowBounds: { origin: { x: 1600, y: 0 }, size: { width: 574, height: 427 } },
    chrome,
    minContent: MIN_CONTENT,
  });
  expect(next).not.toBeNull();
  // Outer frame height is 88% of 1032; content width follows Letter aspect.
  const frameH = 1032 * 0.88;
  const frameW = (frameH - chrome.height) * (612 / 792) + chrome.width;
  expect(next!.size.height).toBe(Math.round(frameH));
  expect(next!.size.width).toBe(Math.round(frameW));
  // A window near the top-right corner stays fully inside the work area.
  expect(next!.origin.x + next!.size.width).toBeLessThanOrEqual(1920);
  expect(next!.origin.y).toBeGreaterThanOrEqual(0);
});

test("fitWindowToBook respects minSize on small screens and skips no-op resizes", () => {
  const small = fitWindowToBook({
    pageWidth: 800,
    pageHeight: 1200,
    rotation: 0,
    layout: "single",
    workArea: { origin: { x: 0, y: 0 }, size: { width: 800, height: 500 } },
    windowBounds: { origin: { x: 0, y: 0 }, size: { width: 800, height: 500 } },
    chrome: NO_CHROME,
    minContent: MIN_CONTENT,
  });
  expect(small).not.toBeNull();
  expect(small!.size.width).toBeGreaterThanOrEqual(MIN_CONTENT.width);
  expect(small!.size.height).toBeGreaterThanOrEqual(MIN_CONTENT.height);
  expect(small!.size.width).toBeLessThanOrEqual(800);
  expect(small!.size.height).toBeLessThanOrEqual(500);

  const alreadyFits = fitWindowToBook({
    pageWidth: 800,
    pageHeight: 1200,
    rotation: 0,
    layout: "auto",
    workArea: WORK_AREA,
    windowBounds: {
      origin: { x: 200, y: 60 },
      size: { width: Math.round(920 * 0.88 * (4 / 3)), height: Math.round(920 * 0.88) },
    },
    chrome: NO_CHROME,
    minContent: MIN_CONTENT,
  });
  expect(alreadyFits).toBeNull();
});

test("fitWindowToBook growOnly expands small windows without shrinking large ones", () => {
  // Large existing placeholder window stays untouched even for a single-page book.
  const large = fitWindowToBook({
    pageWidth: 800,
    pageHeight: 1200,
    rotation: 0,
    layout: "single",
    workArea: WORK_AREA,
    windowBounds: { origin: { x: 100, y: 50 }, size: { width: 1120, height: 840 } },
    chrome: NO_CHROME,
    minContent: MIN_CONTENT,
    growOnly: true,
  });
  expect(large).toBeNull();

  // Small window grows to fit the book, keeping its larger dimension.
  const grown = fitWindowToBook({
    pageWidth: 800,
    pageHeight: 1200,
    rotation: 0,
    layout: "single",
    workArea: WORK_AREA,
    windowBounds: { origin: { x: 100, y: 50 }, size: { width: 900, height: 420 } },
    chrome: NO_CHROME,
    minContent: MIN_CONTENT,
    growOnly: true,
  });
  expect(grown).not.toBeNull();
  expect(grown!.size.width).toBe(900);
  expect(grown!.size.height).toBe(Math.round(920 * 0.88));
});
