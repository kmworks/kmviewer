// Reader HUD visibility and full-screen pointer hiding, owned per window.

import { batch, signal } from "nsh";
import type { AppPreferences } from "kmviewer-native";

export const HUD_IDLE_MS = 2600;
export const HUD_LEAVE_GRACE_MS = 600;
export const POINTER_IDLE_MS = 2000;
export const HUD_TOP_EDGE_PX = 56;
export const HUD_BOTTOM_EDGE_PX = 96;

export interface HudEnvironment {
  isFullScreen: () => boolean;
  preferences: () => AppPreferences;
}

/**
 * Single owner of reader controls visibility.
 *
 * - Edge hover (top / bottom strips) reveals the controls until the pointer
 *   goes idle; moving across the page itself never pops them up.
 * - Center click, `H` / `Tab` and the View menu toggle them explicitly.
 * - Hovering a pill, dragging the scrubber or an open HUD menu holds them.
 * - Page turns, panning, zooming and keyboard navigation never change them.
 * - In full screen the pointer hides once idle while the controls are hidden.
 */
export function createHudController(env: HudEnvironment) {
  const sticky = signal(false);
  const revealed = signal(false);
  const holds = signal<readonly string[]>([]);
  const pointerIdle = signal(false);
  const modeEpoch = signal(0);

  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerTimer: ReturnType<typeof setTimeout> | null = null;

  const fullScreen = () => {
    modeEpoch();
    return env.isFullScreen();
  };
  const alwaysShow = () => fullScreen() && env.preferences().alwaysShowHudFullscreen;

  // Plain accessors, not `computed`: stores may be created under a transient
  // effect/component owner that would dispose memos while the store lives on.
  const visible = () => alwaysShow() || sticky() || revealed() || holds().length > 0;
  const cursorHidden = () =>
    fullScreen() && env.preferences().hideCursorFullscreen && pointerIdle() && !visible();

  function clearHideTimer() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  }

  function scheduleHide(delay = HUD_IDLE_MS) {
    clearHideTimer();
    if (alwaysShow()) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (!alwaysShow() && !sticky() && holds().length === 0) revealed.set(false);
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

    /** Shows the controls until the idle timeout (edge hover, book open). */
    reveal() {
      revealed.set(true);
      scheduleHide();
    },

    /** Explicit toggle (center click, `H` / `Tab`, View menu). */
    toggle() {
      clearHideTimer();
      const show = !visible();
      batch(() => {
        sticky.set(show);
        revealed.set(false);
      });
    },

    /** Tracks pointer movement over the reader; only the edge strips reveal controls. */
    pointerMove(y: number, height: number) {
      if (pointerIdle()) pointerIdle.set(false);
      schedulePointerIdle();
      if (y <= HUD_TOP_EDGE_PX || (height > 0 && y >= height - HUD_BOTTOM_EDGE_PX)) {
        revealed.set(true);
        scheduleHide();
      }
    },

    /** Keeps the controls visible while `key` is active (pill hover, menu, scrub). */
    hold(key: string, active: boolean) {
      const current = holds();
      const has = current.includes(key);
      if (active === has) return;
      holds.set(active ? [...current, key] : current.filter((k) => k !== key));
      if (active) clearHideTimer();
      else if (holds().length === 0 && revealed() && !sticky()) scheduleHide(HUD_LEAVE_GRACE_MS);
    },

    /** Re-reads the window mode; call from the window's `modeChange` event. */
    syncMode() {
      modeEpoch.update((n) => n + 1);
      schedulePointerIdle();
      if (alwaysShow()) clearHideTimer();
      else if (revealed()) scheduleHide();
    },

    /** Resets for a newly opened book: shown briefly, not sticky. */
    reset() {
      batch(() => {
        sticky.set(false);
        holds.set([]);
        revealed.set(true);
        modeEpoch.update((n) => n + 1);
      });
      scheduleHide();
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
