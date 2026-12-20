import { expect, test } from "nsh/test";
import { createHudController } from "./hud";
import { DEFAULT_PREFERENCES } from "./store";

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

test("HUD: only edge movement reveals; toggle is explicit; holds keep it visible", () => {
  const { hud } = setup();
  expect(hud.visible()).toBe(true);

  // Explicit toggle hides, then moving across the middle of the page keeps it hidden.
  hud.toggle();
  expect(hud.visible()).toBe(false);
  hud.pointerMove(400, 800);
  expect(hud.visible()).toBe(false);

  // Top and bottom edge strips reveal it.
  hud.pointerMove(10, 800);
  expect(hud.visible()).toBe(true);
  hud.toggle();
  expect(hud.visible()).toBe(false);
  hud.pointerMove(790, 800);
  expect(hud.visible()).toBe(true);

  // A hold (pill hover / menu / scrub) keeps it visible until released.
  hud.hold("scrubber", true);
  hud.toggle();
  expect(hud.visible()).toBe(true);
  hud.hold("scrubber", false);
  expect(hud.visible()).toBe(false);
  hud.dispose();
});

test("HUD: full screen always-show preference and idle pointer", () => {
  const { hud } = setup({ fullScreen: true, alwaysShow: true });
  expect(hud.visible()).toBe(true);
  hud.toggle();
  expect(hud.visible()).toBe(true);
  expect(hud.cursorHidden()).toBe(false);
  hud.dispose();
});
