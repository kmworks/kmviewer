// Reader HUD visibility and full-screen pointer hiding, owned per window.

import { batch, signal, untracked } from "nsh";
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

/** Independent HUD regions: the top capsules, the paired left/right edge
 * chevrons, and the bottom scrubber. */
export const HUD_ZONES = ["top", "sides", "bottom"] as const;
export type HudZone = (typeof HUD_ZONES)[number];

export interface HudEnvironment {
  isFullScreen: () => boolean;
  preferences: () => AppPreferences;
}

const emptyHolds = (): Record<HudZone, readonly string[]> => ({ top: [], sides: [], bottom: [] });
const zoneFlags = (value: boolean): Record<HudZone, boolean> => ({
  top: value,
  sides: value,
  bottom: value,
});

/**
 * Single owner of reader controls visibility (Apple Books model), split into
 * three independent zones: `top` (top-left / top-right capsules and bookmark),
 * `sides` (left and right edge chevrons together) and `bottom` (scrubber).
 *
 * - Moving the pointer into a zone's edge strip reveals only that zone for as
 *   long as it stays there; leaving the strip hides it after a short grace
 *   period. The top and bottom strips own the window corners so reaching a
 *   corner capsule never pops out the side chevrons. Moving across the page
 *   itself never reveals anything.
 * - Keyboard navigation hides every zone immediately; each stays hidden until
 *   the pointer next enters its edge strip.
 * - Hovering a control, dragging the scrubber or an open HUD menu holds its
 *   own zone visible without pinning the others.
 * - Page turns by pointer, panning and zooming never change visibility.
 * - In full screen the pointer hides once idle while all zones are hidden.
 */
export function createHudController(env: HudEnvironment) {
  const revealed = signal<Record<HudZone, boolean>>(zoneFlags(false));
  const holds = signal<Record<HudZone, readonly string[]>>(emptyHolds());
  const pointerIdle = signal(false);
  const modeEpoch = signal(0);

  const hideTimers: Record<HudZone, ReturnType<typeof setTimeout> | null> = {
    top: null,
    sides: null,
    bottom: null,
  };
  let pointerTimer: ReturnType<typeof setTimeout> | null = null;
  const inEdgeZone: Record<HudZone, boolean> = zoneFlags(false);

  const fullScreen = () => {
    modeEpoch();
    return env.isFullScreen();
  };
  const alwaysShow = () => fullScreen() && env.preferences().alwaysShowHudFullscreen;

  // Plain accessors, not `computed`: stores may be created under a transient
  // effect/component owner that would dispose memos while the store lives on.
  const visible = (zone: HudZone) => alwaysShow() || revealed()[zone] || holds()[zone].length > 0;
  const anyVisible = () => visible("top") || visible("sides") || visible("bottom");
  const cursorHidden = () =>
    fullScreen() && env.preferences().hideCursorFullscreen && pointerIdle() && !anyVisible();

  function clearHideTimer(zone: HudZone) {
    const timer = hideTimers[zone];
    if (timer) clearTimeout(timer);
    hideTimers[zone] = null;
  }

  function scheduleHide(zone: HudZone, delay: number) {
    clearHideTimer(zone);
    if (alwaysShow()) return;
    hideTimers[zone] = setTimeout(() => {
      hideTimers[zone] = null;
      if (!alwaysShow() && untracked(holds)[zone].length === 0) {
        revealed.set({ ...untracked(revealed), [zone]: false });
      }
    }, delay);
  }

  function schedulePointerIdle() {
    if (pointerTimer) clearTimeout(pointerTimer);
    pointerTimer = setTimeout(() => {
      pointerTimer = null;
      pointerIdle.set(true);
    }, POINTER_IDLE_MS);
  }

  function setRevealed(zone: HudZone, value: boolean) {
    const current = untracked(revealed);
    if (current[zone] === value) return;
    revealed.set({ ...current, [zone]: value });
  }

  function updateEdge(zone: HudZone, inside: boolean) {
    if (inside) {
      inEdgeZone[zone] = true;
      clearHideTimer(zone);
      setRevealed(zone, true);
    } else if (inEdgeZone[zone]) {
      inEdgeZone[zone] = false;
      if (untracked(revealed)[zone] && untracked(holds)[zone].length === 0) {
        scheduleHide(zone, HUD_LEAVE_GRACE_MS);
      }
    }
  }

  return {
    visible,
    anyVisible,
    cursorHidden,

    /** Shows every zone briefly (newly opened book). */
    reveal() {
      revealed.set(zoneFlags(true));
      for (const zone of HUD_ZONES) scheduleHide(zone, HUD_OPEN_REVEAL_MS);
    },

    /** Hides edge-revealed controls in every zone at once (keyboard navigation). */
    hideForKeyboard() {
      for (const zone of HUD_ZONES) {
        clearHideTimer(zone);
        inEdgeZone[zone] = false;
      }
      revealed.set(zoneFlags(false));
    },

    /** Tracks the pointer over the reader; each edge strip reveals only its zone. */
    pointerMove(x: number, y: number, width: number, height: number) {
      if (untracked(pointerIdle)) pointerIdle.set(false);
      schedulePointerIdle();
      const shown = untracked(revealed);
      const top = shown.top ? HUD_TOP_LEAVE_PX : HUD_TOP_EDGE_PX;
      const bottom = shown.bottom ? HUD_BOTTOM_LEAVE_PX : HUD_BOTTOM_EDGE_PX;
      const side = shown.sides ? HUD_SIDE_LEAVE_PX : HUD_SIDE_EDGE_PX;
      const inTop = y <= top;
      const inBottom = height > 0 && y >= height - bottom;
      const inSides = !inTop && !inBottom && (x <= side || (width > 0 && x >= width - side));
      updateEdge("top", inTop);
      updateEdge("sides", inSides);
      updateEdge("bottom", inBottom);
    },

    /** The pointer left the reader surface altogether. */
    pointerLeave() {
      for (const zone of HUD_ZONES) updateEdge(zone, false);
    },

    /** Keeps `zone` visible while `key` is active (control hover, menu, scrub). */
    hold(zone: HudZone, key: string, active: boolean) {
      const all = untracked(holds);
      const current = all[zone];
      const has = current.includes(key);
      if (active === has) return;
      const next = active ? [...current, key] : current.filter((k) => k !== key);
      holds.set({ ...all, [zone]: next });
      if (active) clearHideTimer(zone);
      else if (next.length === 0 && untracked(revealed)[zone] && !inEdgeZone[zone]) {
        scheduleHide(zone, HUD_LEAVE_GRACE_MS);
      }
    },

    /** Drops every hold. Called when the HUD unmounts under a full-window sheet,
     * where a hovered control's `onMouseLeave` never fires. */
    clearHolds() {
      const all = untracked(holds);
      if (HUD_ZONES.every((zone) => all[zone].length === 0)) return;
      holds.set(emptyHolds());
      for (const zone of HUD_ZONES) {
        if (untracked(revealed)[zone] && !inEdgeZone[zone]) scheduleHide(zone, HUD_LEAVE_GRACE_MS);
      }
    },

    /** Re-reads the window mode; call from the window's `modeChange` event. */
    syncMode() {
      modeEpoch.update((n) => n + 1);
      schedulePointerIdle();
      for (const zone of HUD_ZONES) {
        if (alwaysShow()) clearHideTimer(zone);
        else if (untracked(revealed)[zone] && !inEdgeZone[zone]) scheduleHide(zone, HUD_LEAVE_GRACE_MS);
      }
    },

    /** Resets for a newly opened book: every zone shown briefly, then hidden. */
    reset() {
      batch(() => {
        holds.set(emptyHolds());
        revealed.set(zoneFlags(true));
        modeEpoch.update((n) => n + 1);
      });
      for (const zone of HUD_ZONES) {
        inEdgeZone[zone] = false;
        scheduleHide(zone, HUD_OPEN_REVEAL_MS);
      }
      schedulePointerIdle();
    },

    dispose() {
      for (const zone of HUD_ZONES) clearHideTimer(zone);
      if (pointerTimer) clearTimeout(pointerTimer);
      pointerTimer = null;
    },
  };
}

export type HudController = ReturnType<typeof createHudController>;
