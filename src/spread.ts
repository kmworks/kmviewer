// Pure spread layout math for single and double page modes.

import type { PageSize } from "kmviewer-native";

/** One screenful in paged mode: 1 or 2 page indices in reading order. */
export interface Spread {
  /** First page index in the spread (stable id). */
  id: number;
  /** Page indices in reading order (first read, then second). */
  pages: number[];
}

export type Direction = "ltr" | "rtl";

function isWide(size: PageSize | undefined): boolean {
  return !!size && size.width > 0 && size.height > 0 && size.width > size.height;
}

/** Groups pages into spreads. Wide (landscape) pages always stand alone;
 * in double mode the cover optionally stands alone too. */
export function buildSpreads(
  pageCount: number,
  sizes: readonly PageSize[],
  double: boolean,
  coverAlone: boolean,
): Spread[] {
  const spreads: Spread[] = [];
  if (!double) {
    for (let i = 0; i < pageCount; i++) spreads.push({ id: i, pages: [i] });
    return spreads;
  }
  let i = 0;
  while (i < pageCount) {
    if ((i === 0 && coverAlone) || isWide(sizes[i])) {
      spreads.push({ id: i, pages: [i] });
      i += 1;
      continue;
    }
    if (i + 1 < pageCount && !isWide(sizes[i + 1])) {
      spreads.push({ id: i, pages: [i, i + 1] });
      i += 2;
    } else {
      spreads.push({ id: i, pages: [i] });
      i += 1;
    }
  }
  return spreads;
}

/** Pages of a spread in left-to-right visual order. In RTL the first-read
 * page sits on the right. */
export function visualOrder(spread: Spread, direction: Direction): number[] {
  return direction === "rtl" ? [...spread.pages].reverse() : spread.pages;
}

/** Index of the spread that contains `page`. */
export function spreadIndexOf(spreads: readonly Spread[], page: number): number {
  const clamped = Math.max(0, page);
  const found = spreads.findIndex((s) => s.pages.includes(clamped));
  return found >= 0 ? found : Math.max(0, spreads.length - 1);
}

/** Label such as `"12"` or `"12–13"` (1-based) for a spread. */
export function spreadLabel(spread: Spread | undefined): string {
  if (!spread || spread.pages.length === 0) return "–";
  if (spread.pages.length === 1) return String(spread.pages[0] + 1);
  const [a, b] = spread.pages;
  return `${Math.min(a, b) + 1}–${Math.max(a, b) + 1}`;
}
