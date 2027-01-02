// Pure spread layout math for single, auto and double page modes.

import type { PageSize } from "kmviewer-native";

/** One screenful in paged mode: 1 or 2 page indices in reading order. */
export interface Spread {
  /** First page index in the spread (stable id). */
  id: number;
  /** Page indices in reading order (first read, then second). */
  pages: number[];
}

export type Direction = "ltr" | "rtl";
export type PagedLayout = "single" | "auto" | "double";

/** Viewport width / height at or above which `auto` pairs two portrait pages
 * side by side. Narrower (square or portrait) viewports show one page so
 * pairing never shrinks pages to half size; at 1.15 two 2:3 pages still render
 * at ~86% of full height. */
export const AUTO_SPREAD_MIN_ASPECT = 1.15;

/** Pixel size after applying a clockwise rotation of `0 | 90 | 180 | 270`. */
export function rotatedSize(size: PageSize | undefined, rotation: number): PageSize {
  if (!size) return { width: 0, height: 0 };
  return rotation % 180 === 0 ? size : { width: size.height, height: size.width };
}

/** Display aspect ratio (width / height) after rotation, or `fallback` when unknown. */
export function rotatedAspect(size: PageSize | undefined, rotation: number, fallback: number): number {
  const s = rotatedSize(size, rotation);
  return s.width > 0 && s.height > 0 ? s.width / s.height : fallback;
}

function orientationOf(size: PageSize | undefined, rotation: number): "portrait" | "landscape" | "unknown" {
  const s = rotatedSize(size, rotation);
  if (s.width <= 0 || s.height <= 0) return "unknown";
  return s.width > s.height ? "landscape" : "portrait";
}

/** Whether a page reads as a landscape (double-wide) image once rotated. */
function isWide(size: PageSize | undefined, rotation: number): boolean {
  return orientationOf(size, rotation) === "landscape";
}

/** All page indices that are not hidden, in reading order. */
export function visiblePageIndices(pageCount: number, hidden?: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    if (!hidden?.has(i)) out.push(i);
  }
  return out;
}

/** Groups visible pages into spreads.
 * - `single` (`false`): one page per spread.
 * - `auto`: adapts to the viewport and page sizes — pairs two known-portrait
 *   pages only when the viewport is wide enough (`viewportAspect >=
 *   AUTO_SPREAD_MIN_ASPECT`), and falls back to one page per spread in narrow
 *   or portrait windows. Unknown or landscape pages always stand alone.
 * - `double` (`true`): pairs pages unless either is known to be landscape.
 * In dual modes the cover optionally stands alone, and `spreadOffset` leaves
 * the first paired page alone to fix misaligned spreads. */
export function buildSpreads(
  pageCount: number,
  sizes: readonly PageSize[],
  layout: boolean | PagedLayout,
  coverAlone: boolean,
  spreadOffset = false,
  hidden?: ReadonlySet<number>,
  rotation = 0,
  viewportAspect = Number.POSITIVE_INFINITY,
): Spread[] {
  const requested: PagedLayout = layout === true ? "double" : layout === false ? "single" : layout;
  const mode: PagedLayout =
    requested === "auto" && viewportAspect < AUTO_SPREAD_MIN_ASPECT ? "single" : requested;
  const visible = visiblePageIndices(pageCount, hidden);
  const spreads: Spread[] = [];
  if (mode === "single") {
    for (const page of visible) spreads.push({ id: page, pages: [page] });
    return spreads;
  }
  const pairable = (page: number): boolean => {
    const o = orientationOf(sizes[page], rotation);
    return mode === "auto" ? o === "portrait" : o !== "landscape";
  };
  const firstPair = coverAlone ? 1 : 0;
  let k = 0;
  while (k < visible.length) {
    const page = visible[k];
    const aloneForParity = (k === 0 && coverAlone) || (k === firstPair && spreadOffset);
    if (aloneForParity || isWide(sizes[page], rotation)) {
      spreads.push({ id: page, pages: [page] });
      k += 1;
      continue;
    }
    const next = k + 1 < visible.length ? visible[k + 1] : undefined;
    if (next !== undefined && pairable(page) && pairable(next)) {
      spreads.push({ id: page, pages: [page, next] });
      k += 2;
    } else {
      spreads.push({ id: page, pages: [page] });
      k += 1;
    }
  }
  return spreads;
}

/** Pages of a spread in left-to-right visual order. In RTL the first-read
 * page sits on the right. */
export function visualOrder(spread: Pick<Spread, "pages">, direction: Direction): number[] {
  return direction === "rtl" ? [...spread.pages].reverse() : spread.pages;
}

/** Index of the spread that contains `page`, or the nearest spread before it
 * (or the last one) when `page` itself is not in any spread. */
export function spreadIndexOf(spreads: readonly Spread[], page: number): number {
  const clamped = Math.max(0, page);
  const found = spreads.findIndex((s) => s.pages.includes(clamped));
  if (found >= 0) return found;
  for (let i = spreads.length - 1; i >= 0; i--) {
    if (spreads[i].pages[0] < clamped) return i;
  }
  return Math.max(0, spreads.length - 1);
}

/** Label such as `"12"` or `"12–13"` (1-based) for a spread. */
export function spreadLabel(spread: Spread | undefined): string {
  if (!spread || spread.pages.length === 0) return "–";
  if (spread.pages.length === 1) return String(spread.pages[0] + 1);
  const [a, b] = spread.pages;
  return `${Math.min(a, b) + 1}–${Math.max(a, b) + 1}`;
}
