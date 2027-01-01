import { expect, test } from "nsh/test";
import { createHudController, HUD_LEAVE_GRACE_MS } from "./hud";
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

test("HUD: edge hover reveals, page movement does not, keyboard hides", () => {
  const { hud } = setup();
  expect(hud.visible()).toBe(true);

  // Keyboard navigation hides at once; moving across the page keeps it hidden.
  hud.hideForKeyboard();
  expect(hud.visible()).toBe(false);
  hud.pointerMove(500, 400, W, H);
  expect(hud.visible()).toBe(false);

  // Top, bottom and both side strips reveal it and keep it visible while inside.
  for (const [x, y] of [
    [500, 12],
    [500, H - 12],
    [10, 400],
    [W - 10, 400],
  ]) {
    hud.hideForKeyboard();
    expect(hud.visible()).toBe(false);
    hud.pointerMove(x, y, W, H);
    expect(hud.visible()).toBe(true);
    hud.pointerMove(x, y + 1, W, H);
    expect(hud.visible()).toBe(true);
  }
  hud.dispose();
});

test("HUD: leaving the edge hides after the grace period unless held", async () => {
  const { hud } = setup();
  hud.pointerMove(500, 10, W, H);
  expect(hud.visible()).toBe(true);

  // A hold (control hover / menu / scrub) survives leaving the edge.
  hud.hold("menu", true);
  hud.pointerMove(500, 400, W, H);
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible()).toBe(true);

  // Releasing the hold outside the edge starts the grace timer, then hides.
  hud.hold("menu", false);
  expect(hud.visible()).toBe(true);
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible()).toBe(false);

  // Leaving the reader surface while in the edge also hides after the grace.
  hud.pointerMove(500, 10, W, H);
  expect(hud.visible()).toBe(true);
  hud.pointerLeave();
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible()).toBe(false);

  // Unmounting the HUD under a sheet clears holds so controls cannot stick.
  hud.hold("nav", true);
  hud.pointerMove(500, 10, W, H);
  hud.pointerMove(500, 400, W, H);
  expect(hud.visible()).toBe(true);
  hud.clearHolds();
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible()).toBe(false);

  // Hysteresis: once revealed, drifting just past the enter threshold keeps it
  // visible; only moving beyond the wider leave threshold hides it.
  hud.hideForKeyboard();
  hud.pointerMove(500, 12, W, H);
  expect(hud.visible()).toBe(true);
  hud.pointerMove(500, 80, W, H);
  expect(hud.visible()).toBe(true);
  hud.pointerMove(500, 120, W, H);
  await wait(HUD_LEAVE_GRACE_MS + 120);
  expect(hud.visible()).toBe(false);
  hud.dispose();
});

test("HUD: full screen always-show preference and idle pointer", () => {
  const { hud } = setup({ fullScreen: true, alwaysShow: true });
  expect(hud.visible()).toBe(true);
  hud.hideForKeyboard();
  expect(hud.visible()).toBe(true);
  expect(hud.cursorHidden()).toBe(false);
  hud.dispose();
});
