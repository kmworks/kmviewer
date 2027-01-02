// End-to-end headless tests: the real `kmviewer-native` Rust engine opens a
// CBZ fixture dropped onto the window, and the reader turns pages, switches
// spreads and jumps through the dialog.
import { expect, open, test } from "nsh/test";
import * as path from "path";

function fixtureUri(name: string): string {
  const full = path.resolve(`tests/fixtures/${name}`).replace(/\\/g, "/");
  const withLeadingSlash = full.startsWith("/") ? full : `/${full}`;
  return `file://${withLeadingSlash.split("/").map(encodeURIComponent).join("/")}`;
}

function sampleCbzUri(): string {
  return fixtureUri("sample.cbz");
}

/** True on a real platform host (`nsh test --target macos`); headless draws nothing. */
async function onRealBackend(app: Awaited<ReturnType<typeof open>>): Promise<boolean> {
  try {
    await app.screenshot(null);
    return true;
  } catch {
    return false;
  }
}

/** Reveals the auto-hiding reader controls by moving the pointer to the top edge
 * and waits for the native fade-in transition to settle before clicking. */
async function showHud(app: Awaited<ReturnType<typeof open>>, scope = "") {
  const p = scope ? `${scope} >> ` : "";
  const id = `${p}id:reader-hud-tools`;
  if (app.viewStyle(id)?.opacity !== 1) {
    // Full-screen comics and PDFs hide the quiet title; hover the top drag
    // strip's band instead so the pointer still enters the top edge zone.
    const target = app.shows(`${p}id:reader-title`) ? `${p}id:reader-title` : `${p}id:window-drag-strip`;
    await app.hover(target);
    await app.waitUntil(() => app.viewStyle(id)?.opacity === 1);
  }
  await app.wait(220);
}

/** Reveals the paired left/right edge chevrons by moving the pointer to a side edge. */
async function showSideHud(app: Awaited<ReturnType<typeof open>>, scope = "") {
  const p = scope ? `${scope} >> ` : "";
  const id = `${p}id:reader-hud-edge-left`;
  if (app.viewStyle(id)?.opacity !== 1) {
    await app.hover(id);
    await app.waitUntil(() => app.viewStyle(id)?.opacity === 1);
  }
  await app.wait(220);
}

/** Reveals the bottom scrubber by moving the pointer to the bottom edge. */
async function showBottomHud(app: Awaited<ReturnType<typeof open>>, scope = "") {
  const p = scope ? `${scope} >> ` : "";
  const id = `${p}id:reader-hud-scrubber`;
  if (app.viewStyle(id)?.opacity !== 1) {
    await app.hover(id);
    await app.waitUntil(() => app.viewStyle(id)?.opacity === 1);
  }
  await app.wait(220);
}

/** Moves the pointer to the page center so edge-revealed controls fade out. */
async function hideHud(app: Awaited<ReturnType<typeof open>>, scope = "") {
  const p = scope ? `${scope} >> ` : "";
  await app.hover(`${p}id:app-root`);
  await app.waitUntil(
    () =>
      app.viewStyle(`${p}id:reader-hud-tools`)?.opacity === 0 &&
      app.viewStyle(`${p}id:reader-hud-edge-left`)?.opacity === 0 &&
      app.viewStyle(`${p}id:reader-hud-scrubber`)?.opacity === 0,
  );
}

/** Reveals the controls and rests the pointer on a HUD pill so auto-hide holds. */
async function holdHud(app: Awaited<ReturnType<typeof open>>, scope = "") {
  const p = scope ? `${scope} >> ` : "";
  await showHud(app, scope);
  await app.hover(`${p}id:reader-hud-tools`);
}

/** Picks an option inside the reader's Display popover and closes it with Escape. */
async function chooseDisplay(app: Awaited<ReturnType<typeof open>>, label: string, scope = "") {
  const p = scope ? `${scope} >> ` : "";
  for (let attempt = 0; attempt < 2; attempt++) {
    await holdHud(app, scope);
    await app.press(`${p}Display options`);
    try {
      await app.waitFor(`${p}id:display-popover`, { timeout: 1000 });
      break;
    } catch {
      // The controls may have faded out right before the press; reveal and retry.
      await showHud(app, scope);
    }
  }
  await app.waitFor(`${p}id:display-popover`);
  await app.press(`${p}${label}`);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(`${p}id:display-popover`));
  // Move the pointer off the HUD pill so its hover hold is released.
  await app.hover(`${p}id:app-root`);
}

const setLayout = (app: Awaited<ReturnType<typeof open>>, mode: "Single" | "Double" | "Scroll", scope = "") =>
  chooseDisplay(app, mode, scope);
const setDirection = (app: Awaited<ReturnType<typeof open>>, dir: "ltr" | "rtl") =>
  chooseDisplay(app, dir === "rtl" ? "Right to Left" : "Left to Right");

test("page transitions and keyboard-hidden controls", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    // Start from default preferences regardless of earlier runs.
    await app.waitFor("id:app-root");
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Reset to Defaults");
    await app.press("Done");

    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    await setLayout(app, "Single");
    await setDirection(app, "ltr");
    await app.keyboard.press("\\");
    await app.keyboard.press("home");
    await app.waitFor("1 / 6");

    // Representative transition styles turn adjacent pages cleanly and keep
    // neighbors mounted (Scroll and None are covered by transition.test.tsx).
    for (const label of ["Cover transition", "Refresh transition", "Fade transition"]) {
      await chooseDisplay(app, label);
      await app.keyboard.press("space");
      await app.waitFor("2 / 6");
      await app.keyboard.press("shift+space");
      await app.waitFor("1 / 6");
    }
    await chooseDisplay(app, "Cover transition");

    // Dragging or clicking the page never turns pages or toggles controls.
    await app.drag("id:reader-viewport", { x: -280, y: 0 });
    await app.wait(250);
    await app.waitFor("1 / 6");
    await app.press("Page 1", { position: { x: 400, y: 400 } });
    await app.wait(250);
    await app.waitFor("1 / 6");

    // Keyboard paging hides controls; the page badge stays visible.
    await showHud(app);
    await app.keyboard.press("space");
    await app.waitFor("2 / 6");
    expect(app.viewStyle("id:reader-hud-tools")?.opacity).toBe(0);
    await app.waitFor("id:reader-page-indicator");
    expect(app.shows("id:reader-progress-bar")).toBe(false);
  } finally {
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Reset to Defaults");
    await app.press("Done");
    await closeWindowFromKeyboard(app);
  }
});

test("quiet zoom indicator and bottom progress bar while controls are hidden", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await app.waitFor("id:app-root");
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Reset to Defaults");
    await app.press("Done");

    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    await app.keyboard.press("home");
    await app.waitFor("id:reader-page-indicator");

    // Zoom indicator appears while controls are hidden and resets zoom.
    await hideHud(app);

    await app.keyboard.press("mod+plus");
    await app.waitFor("id:reader-zoom-indicator");
    await app.press("Reset zoom");
    await app.waitUntil(() => !app.shows("id:reader-zoom-indicator"));

    // Enable progress bar in Settings and verify it shows while controls are hidden.
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Comics & PDF");
    await app.press("Show progress bar while reading");
    await app.press("Done");
    await hideHud(app);
    await app.waitFor("id:reader-progress-bar");
  } finally {
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Reset to Defaults");
    await app.press("Done");
    await closeWindowFromKeyboard(app);
  }
});

test("welcome placeholder shows open actions and closes on Escape", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await showPlaceholder(app);
  expect(app.shows("Open File…")).toBe(true);
  expect(app.shows("Open Folder…")).toBe(true);

  await app.keyboard.press("escape");
  await app.waitUntil(() => app.windowIds().length === 0);
});

test("welcome settings button opens Settings and Escape closes only the dialog", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await showPlaceholder(app);
    await app.waitFor("id:welcome-settings");
    await app.press("id:welcome-settings >> Settings (⌘,)");
    await app.waitFor("Settings");

    // Escape closes Settings without closing the placeholder window.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Settings"));
    expect(app.windowIds().length).toBe(1);
    expect(app.shows("Open a comic to start reading")).toBe(true);

    // Escape also closes Settings when opened over the reader.
    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Settings"));
    expect(app.windowIds().length).toBe(1);
    expect(app.shows("id:reader-hud-tools")).toBe(true);
  } finally {
    if (app.windowIds().length > 0) await closeWindowFromKeyboard(app);
  }
});

test("full screen is remembered across windows and Escape closes the window directly", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await showPlaceholder(app);
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Reset to Defaults");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Settings"));

    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");

    // Windowed comics reserve a top band below the hidden title bar and keep
    // the quiet title inside it, clear of the page.
    await app.waitFor("id:reader-title");
    const windowedBox = app.layout("id:reader-viewport");
    expect(windowedBox).not.toBeNull();
    expect(windowedBox!.y).toBeGreaterThanOrEqual(56);

    // Offscreen AppKit windows on CI have no WindowServer full-screen Space to
    // leave; headless runs cover the full-screen state machine deterministically.
    if (await onRealBackend(app)) return;

    await app.keyboard.press("f");
    await app.waitUntil(() => app.window("main").state()?.mode === "fullScreen", { timeout: 15000 });

    // Full-screen comics use the full height and hide the quiet title so it
    // never overlaps full-bleed art.
    await app.waitUntil(() => (app.layout("id:reader-viewport")?.y ?? -1) === 0);
    expect(app.shows("id:reader-title")).toBe(false);

    // A single Escape in full screen closes the window directly.
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.windowIds().length === 0, { timeout: 15000 });

    // The next window remembers full screen.
    await app.keyboard.press("mod+n");
    await app.waitUntil(() => app.windowIds().length === 1);
    const reopenedId = app.windowIds()[0];
    await app.waitUntil(() => app.window(reopenedId).state()?.mode === "fullScreen", { timeout: 15000 });

    // Text EPUBs keep the quiet title in full screen over their card margin.
    await app.dropFiles(`id:window-${reopenedId} >> id:app-root`, [fixtureUri("novel.epub")]);
    await app.waitFor(`id:window-${reopenedId} >> id:reader-hud-tools`);
    await app.waitFor(`id:window-${reopenedId} >> id:reader-title`);

    // Leaving full screen with F remembers windowed mode for the next window.
    await app.keyboard.press("f");
    await app.waitUntil(() => app.window(reopenedId).state()?.mode === "normal", { timeout: 15000 });
    await closeWindowFromKeyboard(app);

    await app.keyboard.press("mod+n");
    await app.waitUntil(() => app.windowIds().length === 1);
    const windowedId = app.windowIds()[0];
    await app.waitFor(`id:window-${windowedId} >> Open a comic to start reading`);
    expect(app.window(windowedId).state()?.mode).toBe("normal");
  } finally {
    if (app.windowIds().length > 0) {
      if (!app.shows("Settings")) {
        await app.keyboard.press("mod+,");
        await app.waitFor("Settings");
      }
      await app.press("Reset to Defaults");
      await app.keyboard.press("escape");
      await app.waitUntil(() => !app.shows("Settings"));
      while (app.windowIds().length > 0) await closeWindowFromKeyboard(app);
    }
  }
});

test("opening a book in a new window sizes the window to fit the book", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  let secondId: string | undefined;
  try {
    await app.waitFor("id:app-root");
    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    await setLayout(app, "Single");
    await app.keyboard.press("home");
    await app.waitFor("1 / 6");
    await closeWindowFromKeyboard(app);

    // Open the portrait book from Recent in a fresh window: it starts at the
    // 1120×840 default and fits itself to a single portrait page.
    await app.keyboard.press("mod+n");
    await app.waitFor("Recent");
    const before = app.windowIds();
    await app.rightClick("portrait, Page 1 of 6");
    await app.chooseMenuItem("Open in New Window");
    await app.waitUntil(() => app.windowIds().length === before.length + 1);
    secondId = app.windowIds().find((id) => !before.includes(id))!;
    const second = `id:window-${secondId}`;
    await app.waitFor(`${second} >> id:reader-hud-tools`);
    await app.waitFor(`${second} >> portrait`);
    await app.waitUntil(() => {
      const size = app.window(secondId!).state()?.contentBounds.size;
      return !!size && size.width < 900 && size.height > size.width;
    });
  } finally {
    if (secondId && app.windowIds().includes(secondId)) await app.window(secondId).pressClose();
    if (app.windowIds().length > 0) await closeWindowFromKeyboard(app);
  }
});

test("drop a CBZ, turn pages, switch spreads and jump to a page", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");

  // Earlier runs may have saved progress for the deterministic fixture; start
  // from page 1 in single-page RTL without rotation regardless.
  await setLayout(app, "Single");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 5");
  await setDirection(app, "rtl");

  // Switch to double page: cover stands alone, then pages 2–3 pair up, wide
  // page 4 stands alone, page 5 is last.
  await setLayout(app, "Double");
  await app.waitFor("1 / 5");
  await app.keyboard.press("space");
  await app.waitFor("2–3 / 5");
  await app.keyboard.press("space");
  await app.waitFor("4 / 5");

  // RTL: Right arrow goes back to the previous spread.
  await app.keyboard.press("right");
  await app.waitFor("2–3 / 5");

  // Switch to LTR: Right arrow now advances.
  await setDirection(app, "ltr");
  await app.keyboard.press("right");
  await app.waitFor("4 / 5");

  // Go to Page dialog.
  await app.keyboard.press("mod+g");
  await app.waitFor("Go to Page");
  await app.clear("Page number");
  await app.type("Page number", "5");
  await app.press("Go");
  await app.waitFor("5 / 5");

  // Continuous scroll mode keeps the current page.
  await showHud(app);
  await setLayout(app, "Scroll");
  await app.waitFor("5 / 5");

  // The HUD has no close button; Escape closes the reader window directly.
  await showHud(app);
  expect(app.shows("Close book")).toBe(false);
  await closeWindowFromKeyboard(app);
});

test("settings dialog edits preferences and resets to defaults", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await showPlaceholder(app);

  await app.keyboard.press("mod+,");
  await app.waitFor("Settings");
  await app.press("Dark");
  await app.press("Sepia theme");
  await app.press("Comics & PDF");
  await app.press("Constrain scaling to original resolution");
  // Page transition and Color scheme are not duplicated across Settings tabs.
  expect(app.count("text:Page transition")).toBe(1);
  expect(app.count("text:Color scheme")).toBe(0);
  await app.press("Books (EPUB)");
  expect(app.count("text:Color scheme")).toBe(0);
  await app.press("Reset to Defaults");
  await app.press("Done");
  await app.waitFor("Open a comic to start reading");
});

test("color scheme and dual-scheme reader themes unify app chrome and reader backdrop", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await showPlaceholder(app);
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Reset to Defaults");
    await app.press("Done");
    await app.waitFor("Open a comic to start reading");

    // System scheme follows the OS appearance.
    await app.setColorScheme("light");
    await app.waitUntil(() => /^#f6f6f8/i.test(app.viewStyle("id:welcome-root")?.backgroundColor ?? ""));
    await app.setColorScheme("dark");
    await app.waitUntil(() => /^#0d0d10/i.test(app.viewStyle("id:welcome-root")?.backgroundColor ?? ""));

    // Explicit Dark scheme keeps the app dark even when the OS reports light.
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Dark");
    await app.press("Done");
    await app.setColorScheme("light");
    await app.wait(150);
    expect(app.viewStyle("id:welcome-root")?.backgroundColor).toMatch(/^#0d0d10/i);

    // Sepia resolves to two distinct palettes: Dark Sepia in Dark scheme and
    // Light Sepia in Light scheme, shared by the reader backdrop.
    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Sepia theme");
    await app.press("Done");
    await app.waitUntil(() => /^#382e25/i.test(app.viewStyle("id:reader-backdrop")?.backgroundColor ?? ""));
    expect(app.viewStyle("id:reader-page")?.backgroundColor).toBeUndefined();

    await app.keyboard.press("mod+,");
    await app.waitFor("Settings");
    await app.press("Light");
    await app.press("Done");
    await app.waitUntil(() => /^#f4ecd8/i.test(app.viewStyle("id:reader-backdrop")?.backgroundColor ?? ""));
    await app.waitUntil(() => /^#f4ecd8/i.test(app.viewStyle("id:reader-page")?.backgroundColor ?? ""));
    expect(app.viewStyle("id:deck-slot-front")?.backgroundColor).toBeUndefined();

    // Turning pages in Light Sepia keeps the opaque paper sheet on the page
    // box and leaves the deck slot transparent so shadows and tint hold.
    await app.keyboard.press("home");
    await app.keyboard.press("space");
    await app.waitUntil(() => /^#f4ecd8/i.test(app.viewStyle("id:reader-page")?.backgroundColor ?? ""));
    expect(app.viewStyle("id:deck-slot-front")?.backgroundColor).toBeUndefined();
  } finally {
    if (app.windowIds().length > 0) {
      await app.keyboard.press("mod+,");
      await app.waitFor("Settings");
      await app.press("Reset to Defaults");
      await app.press("Done");
      await closeWindowFromKeyboard(app);
    }
  }
});

test("thumbnail overview, scrubber preview and rotation", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");
  await setLayout(app, "Single");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 5");

  // Scrubber hover shows a thumbnail preview bubble.
  await app.hover("Page");
  await app.waitFor("id:scrubber-preview");

  // Thumbnail overview opens with T and jumps to the picked page.
  await app.keyboard.press("t");
  await app.waitFor("id:thumbnail-overview");
  await app.waitFor("5 pages");
  await app.press("Page 4");
  await app.waitFor("4 / 5");

  // In double page mode, rotating 90° turns portrait pages into wide pages
  // so pages 2 and 3 no longer pair up; No Rotation restores pairing.
  await app.keyboard.press("home");
  await setLayout(app, "Double");
  await app.keyboard.press("space");
  await app.waitFor("2–3 / 5");
  await app.keyboard.press("home");
  await app.keyboard.press("]");
  await app.keyboard.press("space");
  await app.waitFor("2 / 5");
  await app.keyboard.press("home");
  await app.keyboard.press("\\");
  await app.keyboard.press("space");
  await app.waitFor("2–3 / 5");

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("shift one page realigns double-page spreads", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await setLayout(app, "Double");
  await app.waitFor("1 / 6");
  // Ensure LTR so Shift+Right moves forward in reading order.
  await app.waitFor("1 / 6");
  await setDirection(app, "ltr");

  await app.keyboard.press("space");
  await app.waitFor("2–3 / 6");
  await app.keyboard.press("shift+right");
  await app.waitFor("3–4 / 6");
  await app.keyboard.press("shift+left");
  await app.waitFor("2–3 / 6");

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("encrypted archive prompts for a password and retries on a wrong one", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("locked.cbz")]);
  await app.waitFor("Password Required");

  await app.type("Password", "no");
  await app.press("Unlock");
  await app.waitFor("Incorrect password. Try again.");

  await app.clear("Password");
  await app.type("Password", "pw1");
  await app.press("Unlock");
  await app.waitFor("1 / 1");

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("hide page skips it in reading order and unhide all restores it", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await setLayout(app, "Single");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");

  // Start clean in case an earlier run left hidden pages.
  await app.keyboard.press("t");
  await app.waitFor("id:thumbnail-overview");
  if (app.shows("Unhide All")) await app.press("Unhide All");
  await app.keyboard.press("escape");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");

  await app.keyboard.press("mod+backspace");
  await app.waitFor("2 / 6");
  await app.keyboard.press("home");
  await app.waitFor("2 / 6");

  await app.keyboard.press("t");
  await app.waitFor("6 pages · 1 hidden");
  await app.press("Unhide All");
  await app.waitFor("6 pages");
  await app.keyboard.press("escape");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("multiple windows keep independent reading sessions", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");
  await setLayout(app, "Single");
  await app.keyboard.press("home");
  await app.waitFor("1 / 5");

  let secondId: string | undefined;
  try {
    // Open a second window and read a different book in it.
    await app.keyboard.press("mod+n");
    expect(app.windowIds().length).toBe(2);
    secondId = app.windowIds().find((id) => id !== "main")!;
    const second = `id:window-${secondId}`;
    await app.waitFor(`${second} >> Open a comic to start reading`);
    await app.dropFiles(`${second} >> id:app-root`, [fixtureUri("portrait.cbz")]);
    await app.waitFor(`${second} >> id:reader-hud-tools`);
    await app.waitFor(`${second} >> portrait`);
    expect(app.shows(`${second} >> sample`)).toBe(false);
    await setLayout(app, "Single", second);
    await app.keyboard.press("home");
    await app.waitFor(`${second} >> 1 / 6`);
    await app.keyboard.press("space");
    await app.waitFor(`${second} >> 2 / 6`);
    // The first window stays on its own page.
    expect(app.shows("id:window-main >> 1 / 5")).toBe(true);

    // Escape in the focused second window closes only it, leaving the first
    // on its own book and page.
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.windowIds().length === 1);
    secondId = undefined;
    expect(app.windowIds()).toEqual(["main"]);
    await app.waitFor("id:window-main >> sample");
    expect(app.shows("id:window-main >> 1 / 5")).toBe(true);
  } finally {
    if (secondId && app.windowIds().includes(secondId)) await app.window(secondId).pressClose();
    if (app.windowIds().length > 0) await closeWindowFromKeyboard(app);
  }
});

test("RTL mirrors scrubber paging buttons", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await setLayout(app, "Single");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");
  await setDirection(app, "rtl");

  // In RTL, Next sits on the left edge and advances in reading order; the
  // bottom scrubber's jump buttons mirror with it.
  await showSideHud(app);
  await app.press("Next page");
  await app.waitFor("2 / 6");
  await showSideHud(app);
  await app.press("Previous page");
  await app.waitFor("1 / 6");
  await showBottomHud(app);
  await app.press("Last page (End)");
  await app.waitFor("6 / 6");
  await showBottomHud(app);
  await app.press("First page (Home)");
  await app.waitFor("1 / 6");
  await app.hover("id:app-root");
  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("searches a text PDF through its embedded text layer", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("text.pdf")]);
  await app.waitFor("id:reader-hud-tools");
  await setLayout(app, "Single");
  await app.keyboard.press("home");
  await app.waitFor("1 / 2");

  await app.keyboard.press("mod+f");
  await app.waitFor("id:find-bar");
  await app.type("Find in book", "second");
  await app.waitFor("1 of 1");
  await app.keyboard.press("enter");
  await app.waitFor("2 / 2");

  // The PDF outline opens in the Contents sheet and jumps back to page 1.
  await app.keyboard.press("escape");
  await app.keyboard.press("t");
  await app.waitFor("id:epub-contents");
  await app.waitFor("Second Chapter");
  await app.press("Chapter One");
  await app.waitUntil(() => !app.shows("id:epub-contents"));
  await app.waitFor("1 / 2");

  // PDF bookmarks toggle from the HUD circle and stay in sync with the sheet.
  const bookmarkCount = () => {
    const label = app.texts().find((t) => /^Bookmarks(?: \(\d+\))?$/.test(t)) ?? "Bookmarks";
    const match = label.match(/\((\d+)\)/);
    return match ? Number(match[1]) : 0;
  };
  const hudBookmarkSelected = () => {
    const node = app.accessibility("id:reader-hud-bookmark");
    return node?.children.some((c) => c.selected) ?? node?.selected ?? false;
  };
  await showHud(app);
  await app.hover("id:reader-hud-bookmark");
  if (hudBookmarkSelected()) {
    await app.press("Remove Bookmark");
    await app.waitUntil(() => !hudBookmarkSelected());
  }
  await app.keyboard.press("t");
  await app.waitFor("id:epub-contents");
  const before = bookmarkCount();
  await app.press("Done");
  await showHud(app);
  await app.hover("id:reader-hud-bookmark");
  await app.press("Add Bookmark");
  await app.waitUntil(() => hudBookmarkSelected());
  await app.waitFor("Remove Bookmark");
  await app.keyboard.press("t");
  await app.waitFor("id:epub-contents");
  await app.waitUntil(() => bookmarkCount() === before + 1);
  await app.press("Remove Bookmark");
  await app.waitUntil(() => bookmarkCount() === before);
  await app.press("Done");
  await app.waitUntil(() => !hudBookmarkSelected());

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("opens a comic EPUB in the paged image reader with OPF metadata", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("comic.epub")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("Comic EPUB");
  await setLayout(app, "Single");
  await app.keyboard.press("home");
  await app.waitFor("1 / 3");

  // page-progression-direction="rtl" from the OPF: Left advances.
  await setDirection(app, "rtl");
  await app.keyboard.press("left");
  await app.waitFor("2 / 3");

  await app.keyboard.press("mod+i");
  await app.waitFor("Fixture Artist");
  await app.press("Done");
  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("reads a text EPUB natively with contents, find, bookmarks and themes", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("novel.epub")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("Novel EPUB");
  await app.keyboard.press("home");
  await app.wait(200);

  // Contents sheet lists the OPF nav TOC and jumps to a chapter.
  await app.keyboard.press("t");
  await app.waitFor("id:epub-contents");
  await app.waitFor("Chapter Two");
  await app.press("Chapter Two");
  await app.waitUntil(() => !app.shows("id:epub-contents"));
  // Wait for any pending re-typeset, then verify we landed in Chapter Two
  // (the middle chapter): stepping to the next chapter reaches the last one,
  // where "Next chapter" is disabled. Page counts vary with font metrics.
  await app.wait(400);
  await showHud(app);
  await app.hover("Page");
  await app.press("Next chapter");
  await app.wait(200);
  let nextDisabled = false;
  try {
    await app.press("Next chapter");
  } catch (e) {
    nextDisabled = (e as { code?: string }).code === "ERR_NSH_TEST_DISABLED";
  }
  expect(nextDisabled).toBe(true);
  await app.hover("id:app-root");

  // Full-text search runs over the book's blocks without OCR.
  await app.keyboard.press("mod+f");
  await app.waitFor("id:find-bar");
  await app.type("Find in book", "unique needle");
  await app.waitFor("1 of 1");
  await app.keyboard.press("enter");
  await app.keyboard.press("escape");

  // Typography popover: switch theme and enlarge text (re-typesets in place).
  await holdHud(app);
  await app.press("Display options");
  await app.waitFor("Typography & Theme");
  await app.press("Sepia theme");
  await app.press("Increase font size");
  await app.press("Increase font size");
  await app.keyboard.press("escape");
  await app.hover("id:app-root");
  await app.wait(300);

  // Bookmarks are saved per book, listed in the Contents sheet and toggled
  // from the HUD bookmark circle (filled / selected while the page is saved).
  const bookmarkCount = () => {
    const label = app.texts().find((t) => /^Bookmarks(?: \(\d+\))?$/.test(t)) ?? "Bookmarks";
    const match = label.match(/\((\d+)\)/);
    return match ? Number(match[1]) : 0;
  };
  const hudBookmarkSelected = () => {
    const node = app.accessibility("id:reader-hud-bookmark");
    return node?.children.some((c) => c.selected) ?? node?.selected ?? false;
  };
  await showHud(app);
  await app.hover("id:reader-hud-bookmark");
  if (hudBookmarkSelected()) {
    await app.press("Remove Bookmark");
    await app.waitUntil(() => !hudBookmarkSelected());
  }
  await app.keyboard.press("t");
  await app.waitFor("id:epub-contents");
  const beforeBookmarks = bookmarkCount();
  await app.press("Add Bookmark");
  await app.waitUntil(() => bookmarkCount() === beforeBookmarks + 1);
  await app.waitFor("Remove Bookmark");
  await app.press("Done");
  await app.waitUntil(() => hudBookmarkSelected());
  // Clicking the filled HUD bookmark again removes it instead of duplicating.
  await showHud(app);
  await app.hover("id:reader-hud-bookmark");
  await app.press("Remove Bookmark");
  await app.waitUntil(() => !hudBookmarkSelected());
  await app.keyboard.press("t");
  await app.waitFor("id:epub-contents");
  await app.waitUntil(() => bookmarkCount() === beforeBookmarks);
  await app.press("Done");

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("More actions opens the in-app menu with submenu, Escape ladder and actions", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await holdHud(app);

  await app.press("More actions");
  await app.waitFor("Copy Page Image");
  expect(app.shows("Rotate Left")).toBe(true);
  expect(app.shows("Filename Encoding")).toBe(true);
  expect(app.shows("Settings…")).toBe(true);
  expect(app.shows("Close Book")).toBe(false);

  // Cascading encoding submenu lists the detected/checked choice.
  await app.press("Filename Encoding");
  await app.waitFor("Automatic");
  expect(app.shows("Japanese (Shift JIS)")).toBe(true);

  // Escape unwinds one level at a time: submenu, then menu, before touching the book.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("Automatic"));
  await app.waitFor("Copy Page Image");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("Copy Page Image"));
  expect(app.shows("id:reader-hud-tools")).toBe(true);

  // Choosing an item closes the menu and runs its action.
  await app.wait(300);
  await holdHud(app);
  await app.press("More actions");
  await app.waitFor("Book Info & Notes…");
  await app.press("Book Info & Notes…");
  await app.waitFor("Book Info & Notes");
  await app.waitUntil(() => !app.shows("Copy Page Image"));
  await app.press("Done");
  await app.waitUntil(() => !app.shows("Book Info & Notes"));

  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("Windows uses styled in-app menus for reader right-click, More and Welcome cards", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "windows" });
  try {
    // `--target` runs on the host OS regardless of `platform`; only headless
    // runs simulate Windows.
    if (await onRealBackend(app)) return;

    await app.waitFor("id:app-root");
    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");

    // Reader right-click opens the styled in-app context menu (not Win32's
    // native popup), with cascading submenus and Escape unwinding.
    await app.rightClick("id:reader-viewport");
    await app.waitFor("Copy Page Image");
    expect(app.menu()).toBeNull();
    expect(app.shows("Layout")).toBe(true);
    expect(app.shows("Show in File Manager")).toBe(true);

    await app.press("Layout");
    await app.waitFor("Single Page");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Single Page"));
    await app.waitFor("Copy Page Image");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Copy Page Image"));
    expect(app.windowIds().length).toBe(1);

    // More (`⋯`) opens on Windows with the same in-app menu rows.
    await holdHud(app);
    await app.press("More actions");
    await app.waitFor("Book Info & Notes…");
    expect(app.menu()).toBeNull();
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Book Info & Notes…"));

    await closeWindowFromKeyboard(app);

    // Welcome Recent card right-click opens the styled in-app context menu
    // at full width instead of a cramped Win32 popup.
    await app.keyboard.press("mod+n");
    await app.waitFor("Recent");
    await app.rightClick("portrait, Page 1 of 6");
    await app.waitFor("Open in New Window");
    expect(app.menu()).toBeNull();
    expect(app.shows("Show in File Manager")).toBe(true);
    expect(app.shows("Remove from Recent")).toBe(true);

    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Open in New Window"));
    expect(app.windowIds().length).toBe(1);

    await app.rightClick("portrait, Page 1 of 6");
    await app.waitFor("Open in New Window");
    const before = app.windowIds();
    await app.press("Open in New Window");
    await app.waitUntil(() => app.windowIds().length === before.length + 1);
  } finally {
    for (let guard = 0; app.windowIds().length > 0 && guard < 6; guard++) {
      await app.keyboard.press("escape");
      await app.wait(350);
    }
  }
});

test("opens an LHA archive in natural page order", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("sample.lzh")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");
  await setLayout(app, "Single");
  await app.keyboard.press("home");
  await app.waitFor("1 / 2");
  await app.keyboard.press("end");
  await app.waitFor("2 / 2");
  await showHud(app);
  await closeWindowFromKeyboard(app);
});

test("auto layout pairs pages in wide windows and falls back to single in narrow ones", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await app.waitFor("id:app-root");
    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    // Auto is the default; press `4` anyway so earlier runs' saved per-book
    // progress cannot pin another layout.
    await app.keyboard.press("4");
    await setDirection(app, "ltr");
    await app.keyboard.press("\\");
    await app.keyboard.press("home");

    // Wide window (960×720 fits 1024×768 CI displays): cover stands alone, then pages pair.
    await app.setViewport(960, 720);
    await app.waitFor("1 / 6");
    await app.keyboard.press("space");
    await app.waitFor("2–3 / 6");

    // Narrow window (640×720, aspect < 1.15): single page, same position.
    await app.setViewport(640, 720);
    await app.waitFor("2 / 6");
    await app.keyboard.press("space");
    await app.waitFor("3 / 6");

    // Widening again pairs spreads around the current page.
    await app.setViewport(960, 700);
    await app.waitFor("2–3 / 6");
    await app.keyboard.press("space");
    await app.waitFor("4–5 / 6");
  } finally {
    await app.setViewport(960, 720);
    await showHud(app);
    await closeWindowFromKeyboard(app);
  }
});

test("text EPUB auto layout adapts pages per view to the window shape", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await app.waitFor("id:app-root");
    await app.dropFiles("id:app-root", [fixtureUri("novel.epub")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("Novel EPUB");
    // Auto is the default; press `4` so earlier runs' saved progress cannot pin another layout.
    await app.keyboard.press("4");
    await app.keyboard.press("home");
    await app.wait(400);

    // Aspect of the front spread row: two A4 pages side by side read ~1.41,
    // a single A4 page reads ~0.71.
    const frontAspect = () => {
      const box = app.layout("id:deck-slot-front >> id:reader-spread");
      return box && box.height > 0 ? box.width / box.height : 0;
    };

    // Wide window (960×720 fits 1024×768 CI displays): two A4 pages side by side.
    await app.setViewport(960, 720);
    await app.waitUntil(() => frontAspect() > 1.2);

    // Narrow window (640×720): single centered page, no re-typeset.
    await app.setViewport(640, 720);
    await app.waitUntil(() => frontAspect() > 0.5 && frontAspect() < 1);

    // Widening again restores the two-page spread.
    await app.setViewport(960, 700);
    await app.waitUntil(() => frontAspect() > 1.2);

    // Pages per view in the Display popover switches between Single and Auto.
    await holdHud(app);
    await app.press("Display options");
    await app.waitFor("Typography & Theme");
    await app.press("Single page per view");
    await app.waitUntil(() => frontAspect() > 0.5 && frontAspect() < 1);
    await app.press("Auto pages per view");
    await app.waitUntil(() => frontAspect() > 1.2);
    await app.keyboard.press("escape");
    await app.hover("id:app-root");
  } finally {
    await app.setViewport(960, 720);
    await showHud(app);
    await closeWindowFromKeyboard(app);
  }
});

/** Closes the focused window in windowed mode with a single `escape` and waits
 * for the debounced session save to settle. */
async function closeWindowFromKeyboard(app: Awaited<ReturnType<typeof open>>) {
  const before = app.windowIds().length;
  await app.keyboard.press("escape");
  if (before > 0) await app.waitUntil(() => app.windowIds().length < before);
  await app.wait(350);
}

/** Ensures a lightweight placeholder window is showing, closing any restored
 * reader window first and opening a fresh placeholder. */
async function showPlaceholder(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("id:app-root");
  if (app.shows("id:reader-hud-tools")) {
    await closeWindowFromKeyboard(app);
    await app.keyboard.press("mod+n");
  }
  await app.waitFor("Open a comic to start reading");
}

test("reopens books from the previous session on launch", async () => {
  const first = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  let second: Awaited<ReturnType<typeof open>> | undefined;
  try {
    await first.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await first.waitFor("id:reader-hud-tools");
    await first.waitFor("portrait");
    // Wait for the debounced open-book list save.
    await first.wait(500);

    second = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
    await second.waitFor("id:reader-hud-tools");
    await second.waitFor("portrait");
    expect(second.shows("Open a comic to start reading")).toBe(false);
  } finally {
    // Leave a clean session for other tests.
    if (second && second.windowIds().length > 0) {
      await closeWindowFromKeyboard(second);
    }
    if (first.windowIds().length > 0) {
      await closeWindowFromKeyboard(first);
    }
  }
});

test("edge hover reveals controls, keyboard hides them; Escape closes the window", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  // Start from a deterministic state regardless of progress saved by earlier tests.
  await setLayout(app, "Single");
  await setDirection(app, "ltr");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");
  const hudOpacity = () => app.viewStyle("id:reader-hud-tools")?.opacity;
  const leftEdgeOpacity = () => app.viewStyle("id:reader-hud-edge-left")?.opacity;
  const rightEdgeOpacity = () => app.viewStyle("id:reader-hud-edge-right")?.opacity;
  const scrubberOpacity = () => app.viewStyle("id:reader-hud-scrubber")?.opacity;
  await showHud(app);
  expect(hudOpacity()).toBe(1);

  // Moving the pointer into the page hides the controls after the leave grace.
  await hideHud(app);

  // Page clicks (center or edges) neither toggle controls nor turn pages.
  await app.press("Page 1");
  await app.wait(250);
  expect(hudOpacity()).toBe(0);
  await app.press("Page 1", { position: { x: 400, y: 400 } });
  await app.wait(250);
  await app.waitFor("1 / 6");
  expect(hudOpacity()).toBe(0);

  // Each edge strip reveals only its own zone: top capsules, paired side
  // chevrons, or bottom scrubber.
  await showHud(app);
  expect(hudOpacity()).toBe(1);
  expect(leftEdgeOpacity()).toBe(0);
  expect(rightEdgeOpacity()).toBe(0);
  expect(scrubberOpacity()).toBe(0);

  await showSideHud(app);
  expect(leftEdgeOpacity()).toBe(1);
  expect(rightEdgeOpacity()).toBe(1);
  expect(scrubberOpacity()).toBe(0);
  await app.waitUntil(() => hudOpacity() === 0);

  await showBottomHud(app);
  expect(scrubberOpacity()).toBe(1);
  expect(hudOpacity()).toBe(0);
  await app.waitUntil(() => leftEdgeOpacity() === 0 && rightEdgeOpacity() === 0);

  // Keyboard paging hides every zone immediately.
  await showHud(app);
  expect(hudOpacity()).toBe(1);
  await app.keyboard.press("space");
  await app.waitFor("2 / 6");
  await app.waitUntil(() => hudOpacity() === 0);
  expect(leftEdgeOpacity()).toBe(0);
  expect(scrubberOpacity()).toBe(0);

  // Edge tab turns pages while the side zone is revealed.
  await showSideHud(app);
  await app.press("Previous page");
  await app.waitFor("1 / 6");

  // Opening Pages from a hovered capsule and returning with the pointer in the
  // page must not leave the controls stuck visible.
  await showHud(app);
  await app.hover("Thumbnail overview (T)");
  await app.press("Thumbnail overview (T)");
  await app.waitFor("id:thumbnail-overview");
  await app.hover("id:app-root");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:thumbnail-overview"));
  await app.waitUntil(() => hudOpacity() === 0);

  // A single Escape in windowed mode closes the reader window directly.
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.windowIds().length === 0);

  // New Window opens a placeholder with Recent books; Return opens the selection.
  await app.keyboard.press("mod+n");
  await app.waitFor("Open a comic to start reading");
  await app.waitFor("Recent");
  await app.keyboard.press("enter");
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await closeWindowFromKeyboard(app);

  // Escape on the placeholder window closes it too.
  await app.keyboard.press("mod+n");
  await app.waitFor("Open a comic to start reading");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.windowIds().length === 0);
  await app.wait(350);
});

test("hidden title bar keeps a top drag strip without blocking controls", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await showPlaceholder(app);
    const winId = app.windowIds()[0];
    const windowWidth = () => app.window(winId).state()!.contentBounds.size.width;

    // Placeholder window: the strip spans the top edge of the window.
    const placeholderStrip = app.layout("id:window-drag-strip");
    expect(placeholderStrip).not.toBeNull();
    expect(placeholderStrip!.x).toBe(0);
    expect(placeholderStrip!.y).toBe(0);
    expect(placeholderStrip!.width).toBe(windowWidth());
    expect(placeholderStrip!.height).toBeGreaterThan(0);

    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    const readerStrip = app.layout("id:window-drag-strip");
    expect(readerStrip).not.toBeNull();
    expect(readerStrip!.y).toBe(0);
    expect(readerStrip!.width).toBe(windowWidth());
    expect(readerStrip!.height).toBeGreaterThan(0);

    // Capsules inside the strip's band sit above it and keep their presses.
    await holdHud(app);
    await app.press("Display options");
    await app.waitFor("id:display-popover");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:display-popover"));

    // The thumbnail overview keeps its own draggable header and a working Done button.
    await app.keyboard.press("t");
    await app.waitFor("id:thumbnail-overview");
    const header = app.layout("id:thumbnail-header");
    expect(header).not.toBeNull();
    expect(header!.y).toBe(0);
    expect(header!.width).toBe(windowWidth());
    await app.press("Done");
    await app.waitUntil(() => !app.shows("id:thumbnail-overview"));
  } finally {
    if (app.windowIds().length > 0) await closeWindowFromKeyboard(app);
  }
});

test("keyboard shortcuts overlay toggles with ? and H and unwinds before the window", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
    await app.waitFor("id:reader-hud-tools");
    await app.waitFor("portrait");
    await setLayout(app, "Single");
    await setDirection(app, "ltr");
    await app.keyboard.press("home");
    await app.waitFor("1 / 6");

    // `?` (shift+/) opens the cheat sheet and hides the floating controls.
    await showHud(app);
    expect(app.viewStyle("id:reader-hud-tools")?.opacity).toBe(1);
    await app.keyboard.press("shift+/");
    await app.waitFor("id:shortcuts-overlay");
    await app.waitFor("Keyboard Shortcuts");
    await app.waitFor("Comic · Left to Right");
    await app.waitFor("Image loupe");
    // Direction-aware caps: in LTR, Right / D advance and Left / A go back.
    const firstCaps = (label: string) => {
      const texts = app.texts();
      const start = texts.indexOf(label);
      return start < 0 ? [] : texts.slice(start + 1).filter((t) => t !== "/").slice(0, 2);
    };
    expect(firstCaps("Next page")).toEqual(["→", "D"]);
    expect(firstCaps("Previous page")).toEqual(["←", "A"]);
    await app.waitUntil(() => app.viewStyle("id:reader-hud-tools")?.opacity === 0);

    // Switching to RTL flips them: Left / A advance and Right / D go back.
    await app.keyboard.press("h");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));
    await app.keyboard.press("r");
    await app.keyboard.press("h");
    await app.waitFor("Comic · Right to Left");
    expect(firstCaps("Next page")).toEqual(["←", "A"]);
    expect(firstCaps("Previous page")).toEqual(["→", "D"]);
    await app.keyboard.press("h");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));
    await app.keyboard.press("r");
    await app.keyboard.press("h");
    await app.waitFor("Comic · Left to Right");

    // Reader shortcuts stand down while the cheat sheet is open.
    await app.keyboard.press("space");
    await app.wait(200);
    await app.waitFor("1 / 6");
    expect(app.shows("id:shortcuts-overlay")).toBe(true);

    // `?` toggles it closed; `H` opens it again.
    await app.keyboard.press("shift+/");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));
    await app.keyboard.press("h");
    await app.waitFor("id:shortcuts-overlay");

    // Escape unwinds only the cheat sheet, leaving the window open.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));
    expect(app.windowIds().length).toBe(1);
    await app.waitFor("1 / 6");

    // Clicking outside the card dismisses it; the close button does too.
    await app.keyboard.press("h");
    await app.waitFor("id:shortcuts-overlay");
    await app.press("id:shortcuts-backdrop", { position: { x: 12, y: 420 } });
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));
    await app.keyboard.press("h");
    await app.waitFor("id:shortcuts-overlay");
    await app.press("Close shortcuts");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));

    // Pointer users reach it from the More menu.
    await holdHud(app);
    await app.press("More actions");
    await app.press("Keyboard Shortcuts");
    await app.waitFor("id:shortcuts-overlay");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));

    // Text EPUBs list Contents & bookmarks instead of comic-only tools.
    await app.dropFiles("id:app-root", [fixtureUri("novel.epub")]);
    await app.waitFor("Novel EPUB");
    await app.keyboard.press("h");
    await app.waitFor("id:shortcuts-overlay");
    await app.waitFor("Contents & bookmarks");
    expect(app.shows("Image loupe")).toBe(false);
    expect(app.shows("Zoom in / out / reset")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));

    // Placeholder window: `H` shows the Welcome shortcuts, and Escape unwinds
    // the overlay before a second Escape closes the window.
    await closeWindowFromKeyboard(app);
    await app.keyboard.press("mod+n");
    await app.waitFor("Open a comic to start reading");
    await app.keyboard.press("h");
    await app.waitFor("id:shortcuts-overlay");
    await app.waitFor("Open selected book");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:shortcuts-overlay"));
    expect(app.windowIds().length).toBe(1);
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.windowIds().length === 0);
    await app.wait(350);
  } finally {
    while (app.windowIds().length > 0) {
      if (app.shows("id:shortcuts-overlay")) await app.keyboard.press("escape");
      await closeWindowFromKeyboard(app);
    }
  }
});
