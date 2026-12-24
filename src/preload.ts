// Preload windows and page prioritization matching KMReader's ReaderPreloadWindow.

import type { PreloadProfile } from "kmviewer-native";

export interface PreloadWindow {
  /** Visible pages before the current one to extract & decode ahead. */
  before: number;
  /** Visible pages after the current one to extract & decode ahead. */
  after: number;
  /** Pages before the current one whose decoded paths stay warm. */
  keepBefore: number;
  /** Pages after the current one whose decoded paths stay warm. */
  keepAfter: number;
}

// Forward reach covers the next dual-page spread (partner at +1, next spread
// at +2/+3) so tap turns never land on a cold spread. Keep ranges stay >= the
// preload window with margin so quick flips back stay warm at no decode cost.
export const PRELOAD_WINDOWS: Record<PreloadProfile, PreloadWindow> = {
  lowMemory: { before: 1, after: 3, keepBefore: 1, keepAfter: 3 },
  balanced: { before: 3, after: 5, keepBefore: 5, keepAfter: 7 },
  fastTurns: { before: 5, after: 7, keepBefore: 7, keepAfter: 9 },
};

export function preloadWindow(profile: PreloadProfile): PreloadWindow {
  return PRELOAD_WINDOWS[profile] ?? PRELOAD_WINDOWS.balanced;
}

/** Visible page indices to warm, in priority order: current page, then forward
 * (`+1..+after`), then backward (`-1..-before`). Hidden pages are skipped. */
export function prioritizedPageWindow(
  center: number,
  visible: readonly number[],
  window: Pick<PreloadWindow, "before" | "after">,
): number[] {
  if (visible.length === 0) return [];
  let pos = visible.indexOf(center);
  if (pos < 0) {
    pos = visible.findIndex((p) => p >= center);
    if (pos < 0) pos = visible.length - 1;
  }
  const out: number[] = [visible[pos]];
  const forwardEnd = Math.min(visible.length - 1, pos + Math.max(0, window.after));
  for (let i = pos + 1; i <= forwardEnd; i++) out.push(visible[i]);
  const backwardEnd = Math.max(0, pos - Math.max(0, window.before));
  for (let i = pos - 1; i >= backwardEnd; i--) out.push(visible[i]);
  return out;
}

/** Pages whose decoded paths should stay warm around `center`. */
export function keepPageSet(center: number, visible: readonly number[], window: PreloadWindow): Set<number> {
  return new Set(
    prioritizedPageWindow(center, visible, { before: window.keepBefore, after: window.keepAfter }),
  );
}
