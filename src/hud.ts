// Reader HUD visibility and full-screen pointer hiding, owned per window.

import { batch, signal } from "nsh";
import type { AppPreferences } from "kmviewer-native";

export const HUD_OPEN_REVEAL_MS = 2200;
export const HUD_LEAVE_GRACE_MS = 750;
export const POINTER_IDLE_MS = 2000;
// Enter thresholds are tight so casual page movement never reveals controls;
// wider leave thresholds (hysteresis) keep them steady while the pointer
// moves around the revealed controls.
export const HUD_TOP_EDGE_PX = 64;
export const HUD_BOTTOM_EDGE_PX = 96;
export const HUD_SIDE_EDGE_PX = 48;
export const HUD_TOP_LEAVE_PX = 96;
export const HUD_BOTTOM_LEAVE_PX = 128;
export const HUD_SIDE_LEAVE_PX = 72;

export interface HudEnvironment {
  isFullScreen: () => boolean;
  preferences: () => AppPreferences;
}

/**
 * Single owner of reader controls visibility (Apple Books model).
 *
 * - Moving the pointer into the top, bottom or side edge strips reveals the
 *   controls for as long as it stays there; leaving the strips hides them
 *   after a short grace period. Moving across the page itself never reveals.
 * - Keyboard navigation hides the controls immediately; they stay hidden
 *   until the pointer next enters an edge strip.
 * - Hovering a control, dragging the scrubber or an open HUD menu holds them.
 * - Page turns by pointer, panning and zooming never change them.
 * - In full screen the pointer hides once idle while the controls are hidden.
 */
export function createHudController(env: HudEnvironment) {
  const revealed = signal(false);
  const holds = signal<readonly string[]>([]);
  const pointerIdle = signal(false);
  const modeEpoch = signal(0);

  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerTimer: ReturnType<typeof setTimeout> | null = null;
  let inEdgeZone = false;

  const fullScreen = () => {
    modeEpoch();
    return env.isFullScreen();
  };
  const alwaysShow = () => fullScreen() && env.preferences().alwaysShowHudFullscreen;

  // Plain accessors, not `computed`: stores may be created under a transient
  // effect/component owner that would dispose memos while the store lives on.
  const visible = () => alwaysShow() || revealed() || holds().length > 0;
  const cursorHidden = () =>
    fullScreen() && env.preferences().hideCursorFullscreen && pointerIdle() && !visible();

  function clearHideTimer() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  }

  function scheduleHide(delay: number) {
    clearHideTimer();
    if (alwaysShow()) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (!alwaysShow() && holds().length === 0) revealed.set(false);
    }, delay);
  }

  function schedulePointerIdle() {
    if (pointerTimer) clearTimeout(pointerTimer);
    pointerTimer = setTimeout(() => {
      pointerTimer = null;
      pointerIdle.set(true);
    }, POINTER_IDLE_MS);
  }

  return {
    visible,
    cursorHidden,

    /** Shows the controls briefly (newly opened book). */
    reveal() {
      revealed.set(true);
      scheduleHide(HUD_OPEN_REVEAL_MS);
    },

    /** Hides edge-revealed controls at once (keyboard navigation). */
    hideForKeyboard() {
      clearHideTimer();
      inEdgeZone = false;
      revealed.set(false);
    },

    /** Tracks the pointer over the reader; only the edge strips reveal controls. */
    pointerMove(x: number, y: number, width: number, height: number) {
      if (pointerIdle()) pointerIdle.set(false);
      schedulePointerIdle();
      const shown = revealed();
      const top = shown ? HUD_TOP_LEAVE_PX : HUD_TOP_EDGE_PX;
      const bottom = shown ? HUD_BOTTOM_LEAVE_PX : HUD_BOTTOM_EDGE_PX;
      const side = shown ? HUD_SIDE_LEAVE_PX : HUD_SIDE_EDGE_PX;
      const edge =
        y <= top ||
        (height > 0 && y >= height - bottom) ||
        x <= side ||
        (width > 0 && x >= width - side);
      if (edge) {
        inEdgeZone = true;
        clearHideTimer();
        if (!revealed()) revealed.set(true);
      } else if (inEdgeZone) {
        inEdgeZone = false;
        if (revealed() && holds().length === 0) scheduleHide(HUD_LEAVE_GRACE_MS);
      }
    },

    /** The pointer left the reader surface altogether. */
    pointerLeave() {
      if (!inEdgeZone) return;
      inEdgeZone = false;
      if (revealed() && holds().length === 0) scheduleHide(HUD_LEAVE_GRACE_MS);
    },

    /** Keeps the controls visible while `key` is active (control hover, menu, scrub). */
    hold(key: string, active: boolean) {
      const current = holds();
      const has = current.includes(key);
      if (active === has) return;
      holds.set(active ? [...current, key] : current.filter((k) => k !== key));
      if (active) clearHideTimer();
      else if (holds().length === 0 && revealed() && !inEdgeZone) scheduleHide(HUD_LEAVE_GRACE_MS);
    },

    /** Drops every hold. Called when the HUD unmounts under a full-window sheet,
     * where a hovered control's `onMouseLeave` never fires. */
    clearHolds() {
      if (holds().length === 0) return;
      holds.set([]);
      if (revealed() && !inEdgeZone) scheduleHide(HUD_LEAVE_GRACE_MS);
    },

    /** Re-reads the window mode; call from the window's `modeChange` event. */
    syncMode() {
      modeEpoch.update((n) => n + 1);
      schedulePointerIdle();
      if (alwaysShow()) clearHideTimer();
      else if (revealed() && !inEdgeZone) scheduleHide(HUD_LEAVE_GRACE_MS);
    },

    /** Resets for a newly opened book: shown briefly, then hidden. */
    reset() {
      batch(() => {
        holds.set([]);
        revealed.set(true);
        modeEpoch.update((n) => n + 1);
      });
      inEdgeZone = false;
      scheduleHide(HUD_OPEN_REVEAL_MS);
      schedulePointerIdle();
    },

    dispose() {
      clearHideTimer();
      if (pointerTimer) clearTimeout(pointerTimer);
      pointerTimer = null;
    },
  };
}

export type HudController = ReturnType<typeof createHudController>;
