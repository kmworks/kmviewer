import { expect, test } from "nsh/test";
import { createHudController, HUD_LEAVE_GRACE_MS, HUD_ZONES, type HudZone } from "./hud";
import { DEFAULT_PREFERENCES } from "./store";

const W = 1000;
const H = 800;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(options?: { fullScreen?: boolean; alwaysShow?: boolean }) {
  let fullScreen = options?.fullScreen ?? false;
  const prefs = { ...DEFAULT_PREFERENCES, alwaysShowHudFullscreen: options?.alwaysShow ?? false };
  const hud = createHudController({
    isFullScreen: () => fullScreen,
    preferences: () => prefs,
  });
  hud.reset();
  return {
    hud,
    setFullScreen: (on: boolean) => {
      fullScreen = on;
      hud.syncMode();
    },
  };
}

function snapshot(hud: ReturnType<typeof createHudController>): Record<HudZone, boolean> {
  return {
    top: hud.visible("top"),
    sides: hud.visible("sides"),
    bottom: hud.visible("bottom"),
  };
}

test("HUD: each edge strip reveals only its own zone, keyboard hides all", () => {
  const { hud } = setup();
  expect(snapshot(hud)).toEqual({ top: true, sides: true, bottom: true });
  expect(hud.anyVisible()).toBe(true);

  // Keyboard navigation hides every zone; moving across the page keeps them hidden.
  hud.hideForKeyboard();
  expect(snapshot(hud)).toEqual({ top: false, sides: false, bottom: false });
  expect(hud.anyVisible()).toBe(false);
  hud.pointerMove(500, 400, W, H);
  expect(snapshot(hud)).toEqual({ top: false, sides: false, bottom: false });

  // Top strip (including top corners) reveals only the top capsules.
  for (const [x, y] of [
    [500, 12],
    [10, 12],
    [W - 10, 12],
  ]) {
    hud.hideForKeyboard();
    hud.pointerMove(x, y, W, H);
    expect(snapshot(hud)).toEqual({ top: true, sides: false, bottom: false });
  }

  // Bottom strip (including bottom corners) reveals only the scrubber.
  for (const [x, y] of [
    [500, H - 12],
    [10, H - 12],
    [W - 10, H - 12],
  ]) {
    hud.hideForKeyboard();
    hud.pointerMove(x, y, W, H);
    expect(snapshot(hud)).toEqual({ top: false, sides: false, bottom: true });
  }

  // Either side strip between top and bottom reveals both edge chevrons together.
  for (const [x, y] of [
    [10, 400],
    [W - 10, 400],
  ]) {
    hud.hideForKeyboard();
    hud.pointerMove(x, y, W, H);
    expect(snapshot(hud)).toEqual({ top: false, sides: true, bottom: false });
    hud.pointerMove(x, y + 1, W, H);
    expect(snapshot(hud)).toEqual({ top: false, sides: true, bottom: false });
  }
  hud.dispose();
});

test("HUD: zones hide independently after the grace period unless held", async () => {
  const { hud } = setup();
  hud.hideForKeyboard();

  // Reveal top, then move to the side strip: sides reveal immediately while
  // top fades out after the leave grace.
  hud.pointerMove(500, 10, W, H);
  expect(snapshot(hud)).toEqual({ top: true, sides: false, bottom: false });
  hud.pointerMove(10, 400, W, H);
  expect(snapshot(hud)).toEqual({ top: true, sides: true, bottom: false });
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(snapshot(hud)).toEqual({ top: false, sides: true, bottom: false });

  // A hold (control hover / menu / scrub) survives leaving its own zone.
  hud.pointerMove(500, H - 10, W, H);
  expect(snapshot(hud)).toEqual({ top: false, sides: true, bottom: true });
  hud.hold("bottom", "menu", true);
  hud.pointerMove(500, 400, W, H);
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(snapshot(hud)).toEqual({ top: false, sides: false, bottom: true });

  // Releasing the hold outside the edge starts the grace timer, then hides.
  hud.hold("bottom", "menu", false);
  expect(hud.visible("bottom")).toBe(true);
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible("bottom")).toBe(false);

  // Leaving the reader surface while in an edge also hides after the grace.
  hud.pointerMove(500, 10, W, H);
  expect(hud.visible("top")).toBe(true);
  hud.pointerLeave();
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(snapshot(hud)).toEqual({ top: false, sides: false, bottom: false });

  // Unmounting the HUD under a sheet clears holds so controls cannot stick.
  hud.hold("top", "nav", true);
  hud.pointerMove(500, 10, W, H);
  hud.pointerMove(500, 400, W, H);
  expect(hud.visible("top")).toBe(true);
  hud.clearHolds();
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible("top")).toBe(false);

  // Hysteresis applies per zone: drifting past the enter threshold keeps the
  // zone visible; only moving beyond the wider leave threshold hides it.
  hud.hideForKeyboard();
  hud.pointerMove(500, 12, W, H);
  expect(hud.visible("top")).toBe(true);
  hud.pointerMove(500, 80, W, H);
  expect(hud.visible("top")).toBe(true);
  hud.pointerMove(500, 120, W, H);
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible("top")).toBe(false);
  hud.dispose();
});

test("HUD: full screen always-show preference and idle pointer", () => {
  const { hud } = setup({ fullScreen: true, alwaysShow: true });
  for (const zone of HUD_ZONES) expect(hud.visible(zone)).toBe(true);
  hud.hideForKeyboard();
  for (const zone of HUD_ZONES) expect(hud.visible(zone)).toBe(true);
  expect(hud.cursorHidden()).toBe(false);
  hud.dispose();
});
