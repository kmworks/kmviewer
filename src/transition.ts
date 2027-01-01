// Pure page-turn transition math (Cover, Scroll, Refresh, Fade, None).

import type { PageTransitionStyle, ReadingDirection } from "kmviewer-native";

export interface TransitionFrame {
  /** Outgoing slot translateX in points. */
  fromX: number;
  /** Incoming slot translateX in points. */
  toX: number;
  /** Outgoing slot opacity. */
  fromOpacity: number;
  /** Incoming slot opacity. */
  toOpacity: number;
  /** Outgoing slot stacking order. */
  fromZ: number;
  /** Incoming slot stacking order. */
  toZ: number;
  /** Whether the outgoing slot casts the elevated moving shadow. */
  fromElevated: boolean;
  /** Whether the incoming slot casts the elevated moving shadow. */
  toElevated: boolean;
  /** CSS `mask-image` for the incoming slot (`refresh` only). */
  toMask?: string;
}

/** Physical direction the outgoing page exits toward (`-1` left, `+1` right). */
export function exitDirection(delta: 1 | -1, direction: ReadingDirection): -1 | 1 {
  const forwardLeft = direction !== "rtl";
  if (delta === 1) return forwardLeft ? -1 : 1;
  return forwardLeft ? 1 : -1;
}

/** Kindle-style soft sweep mask revealing the incoming page from one edge.
 * Only the gradient's alpha channel masks the view (never drawn as a color).
 * Uses a fixed stop count and legacy sRGB stops so NSH's native `mask-image`
 * transition interpolates stop positions smoothly between frames. */
export function refreshSweepMask(sweep: "to left" | "to right", progress: number, bandPercent = 16): string {
  const p = Math.min(1, Math.max(0, progress));
  const band = Math.max(4, bandPercent);
  const front = p * (100 + band);
  const solid = front - band;
  const fmt = (v: number) => `${Math.round(v * 100) / 100}%`;
  return [
    `linear-gradient(${sweep}`,
    `#000 0%`,
    `#000 ${fmt(solid)}`,
    `rgba(0,0,0,0.65) ${fmt(solid + band * 0.35)}`,
    `rgba(0,0,0,0.2) ${fmt(solid + band * 0.72)}`,
    `transparent ${fmt(front)}`,
    `transparent 100%)`,
  ].join(", ");
}

/** Computes slot transforms, stacking and masks for `progress` in `0..1`. */
export function transitionFrame(
  style: PageTransitionStyle,
  delta: 1 | -1,
  direction: ReadingDirection,
  progress: number,
  extent: number,
  bandPercent = 16,
): TransitionFrame {
  const p = Math.min(1, Math.max(0, progress));
  const exit = exitDirection(delta, direction);
  switch (style) {
    case "scroll":
      return {
        fromX: p * exit * extent,
        toX: (p - 1) * exit * extent,
        fromOpacity: 1,
        toOpacity: 1,
        fromZ: 1,
        toZ: 2,
        fromElevated: false,
        toElevated: false,
      };
    case "refresh":
      return {
        fromX: 0,
        toX: 0,
        fromOpacity: 1,
        toOpacity: 1,
        fromZ: 1,
        toZ: 2,
        fromElevated: false,
        toElevated: false,
        toMask: refreshSweepMask(exit < 0 ? "to left" : "to right", p, bandPercent),
      };
    case "fade":
      return {
        fromX: 0,
        toX: 0,
        fromOpacity: 1,
        toOpacity: p,
        fromZ: 1,
        toZ: 2,
        fromElevated: false,
        toElevated: false,
      };
    case "none":
      return {
        fromX: 0,
        toX: 0,
        fromOpacity: p < 1 ? 1 : 0,
        toOpacity: p >= 1 ? 1 : 0,
        fromZ: 1,
        toZ: 2,
        fromElevated: false,
        toElevated: false,
      };
    case "cover":
    default:
      if (delta === 1) {
        // Forward: current page slides off like a cover over the stationary next page.
        return {
          fromX: p * exit * extent,
          toX: 0,
          fromOpacity: 1,
          toOpacity: 1,
          fromZ: 2,
          toZ: 1,
          fromElevated: true,
          toElevated: false,
        };
      }
      // Backward: previous page slides in on top of the stationary current page.
      return {
        fromX: 0,
        toX: (p - 1) * exit * extent,
        fromOpacity: 1,
        toOpacity: 1,
        fromZ: 1,
        toZ: 2,
        fromElevated: false,
        toElevated: true,
      };
  }
}

export type DeckRole = "prev" | "front" | "next";

export interface DeckTurn {
  from: number;
  to: number;
  delta: 1 | -1;
}

/** Role of physical deck slot `slot` while `center` holds the front spread. */
export function deckSlotRole(slot: number, center: number): DeckRole {
  if (slot === center) return "front";
  return slot === (center + 1) % 3 ? "next" : "prev";
}

/** Physical slot that becomes front once a committed turn finishes. */
export function nextCenterSlot(center: number, delta: 1 | -1): number {
  return (center + (delta === 1 ? 1 : 2)) % 3;
}

/** Spread shown by physical `slot`. During a turn, the outgoing, incoming and
 * remaining neighbor keep their spreads; rotating `center` on commit then
 * promotes the incoming slot in place so its page view is never remounted. */
export function deckSlotSpread(slot: number, center: number, current: number, turn: DeckTurn | null): number {
  const role = deckSlotRole(slot, center);
  if (!turn) return role === "front" ? current : role === "next" ? current + 1 : current - 1;
  if (role === "front") return turn.from;
  return role === (turn.delta === 1 ? "next" : "prev") ? turn.to : turn.from - turn.delta;
}
