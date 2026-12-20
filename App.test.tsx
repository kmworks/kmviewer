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

/** Reveals the auto-hiding reader controls when they are currently hidden. */
async function showHud(app: Awaited<ReturnType<typeof open>>) {
  if (app.viewStyle("id:reader-hud-tools")?.opacity === 0) await app.keyboard.press("h");
}

test("welcome screen shows open actions", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.waitFor("Open a comic to start reading");
  expect(app.shows("Open File…")).toBe(true);
  expect(app.shows("Open Folder…")).toBe(true);
});

test("drop a CBZ, turn pages, switch spreads and jump to a page", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");

  // Earlier runs may have saved progress for the deterministic fixture; start
  // from page 1 in single-page RTL without rotation regardless.
  await app.press("Single page (1)");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 5");
  if (app.shows("LTR")) await app.press("LTR");

  // Switch to double page: cover stands alone, then pages 2–3 pair up, wide
  // page 4 stands alone, page 5 is last.
  await app.press("Double page (2)");
  await app.waitFor("1 / 5");
  await app.keyboard.press("space");
  await app.waitFor("2–3 / 5");
  await app.keyboard.press("space");
  await app.waitFor("4 / 5");

  // RTL: Right arrow goes back to the previous spread.
  await app.keyboard.press("right");
  await app.waitFor("2–3 / 5");

  // Switch to LTR: Right arrow now advances.
  await app.press("RTL");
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
  await app.press("Continuous scroll (3)");
  await app.waitFor("5 / 5");

  // Close returns to the welcome screen with the book in Recent.
  await showHud(app);
  await app.press("Close book");
  await app.waitFor("Recent");
  await app.waitFor("Page 5 of 5");
});

test("settings dialog edits preferences and resets to defaults", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.waitFor("Open a comic to start reading");

  await app.keyboard.press("mod+,");
  await app.waitFor("Settings");
  await app.press("Constrain scaling to original resolution");
  await app.press("Black");
  await app.press("Reset to Defaults");
  await app.press("Done");
  await app.waitFor("Open a comic to start reading");
});

test("thumbnail overview, scrubber preview and rotation", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");
  await app.press("Single page (1)");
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
  await app.press("Double page (2)");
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
  await app.press("Close book");
});

test("shift one page realigns double-page spreads", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.press("Double page (2)");
  await app.waitFor("1 / 6");
  // Ensure LTR so Shift+Right moves forward in reading order.
  await app.waitFor("1 / 6");
  if (app.shows("RTL")) await app.press("RTL");

  await app.keyboard.press("space");
  await app.waitFor("2–3 / 6");
  await app.keyboard.press("shift+right");
  await app.waitFor("3–4 / 6");
  await app.keyboard.press("shift+left");
  await app.waitFor("2–3 / 6");

  await showHud(app);
  await app.press("Close book");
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
  await app.press("Close book");
});

test("hide page skips it in reading order and unhide all restores it", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await app.press("Single page (1)");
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
  await app.press("Close book");
});

test("multiple windows keep independent reading sessions", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [sampleCbzUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");
  await app.press("Single page (1)");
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
    await app.press(`${second} >> Single page (1)`);
    await app.keyboard.press("home");
    await app.waitFor(`${second} >> 1 / 6`);
    await app.keyboard.press("space");
    await app.waitFor(`${second} >> 2 / 6`);
    // The first window stays on its own page.
    expect(app.shows("id:window-main >> 1 / 5")).toBe(true);

    // Closing the second window leaves the first on its own book and page.
    await app.window(secondId).pressClose();
    secondId = undefined;
    expect(app.windowIds()).toEqual(["main"]);
    await app.waitFor("id:window-main >> sample");
    expect(app.shows("id:window-main >> 1 / 5")).toBe(true);
  } finally {
    if (secondId && app.windowIds().includes(secondId)) await app.window(secondId).pressClose();
    await closeBookFromKeyboard(app);
  }
});

test("RTL mirrors scrubber paging buttons", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.press("Single page (1)");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");
  if (app.shows("LTR")) await app.press("LTR");

  // In RTL, Next sits left of the scrubber and advances in reading order.
  await showHud(app);
  await app.press("Next page");
  await app.waitFor("2 / 6");
  await app.press("Previous page");
  await app.waitFor("1 / 6");
  await app.press("Last page (End)");
  await app.waitFor("6 / 6");
  await app.press("First page (Home)");
  await app.waitFor("1 / 6");
  await app.press("Close book");
  await app.waitFor("Recent");
});

test("searches a text PDF through its embedded text layer", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("text.pdf")]);
  await app.waitFor("id:reader-hud-tools");
  await app.keyboard.press("home");
  await app.waitFor("1 / 2");

  await app.keyboard.press("mod+f");
  await app.waitFor("id:find-bar");
  await app.type("Find in book", "second");
  await app.waitFor("1 of 1");
  await app.keyboard.press("enter");
  await app.waitFor("2 / 2");

  await app.keyboard.press("escape");
  await showHud(app);
  await app.press("Close book");
  await app.waitFor("Recent");
});

test("opens an LHA archive in natural page order", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("sample.lzh")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("sample");
  await app.keyboard.press("home");
  await app.waitFor("1 / 2");
  await app.keyboard.press("end");
  await app.waitFor("2 / 2");
  await showHud(app);
  await app.press("Close book");
  await app.wait(400);
});

/** Closes any open book in windowed mode with a single `escape`. */
async function closeBookFromKeyboard(app: Awaited<ReturnType<typeof open>>) {
  await app.keyboard.press("escape");
  await app.wait(400);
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
    if (second) {
      await closeBookFromKeyboard(second);
      await second.waitFor("Open a comic to start reading");
      await second.wait(300);
    }
    await closeBookFromKeyboard(first);
  }
});

test("center click toggles controls cleanly; Escape closes and Welcome keyboard reopens", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [fixtureUri("portrait.cbz")]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  // Start from a deterministic state regardless of progress saved by earlier tests.
  await app.press("Single page (1)");
  if (app.shows("RTL")) await app.press("RTL");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");
  const hudOpacity = () => app.viewStyle("id:reader-hud-tools")?.opacity;
  expect(hudOpacity()).toBe(1);

  // Center click hides the controls without flashing them first.
  await app.press("Page 1");
  expect(hudOpacity()).toBe(0);

  // Turning pages by keyboard or side-zone click leaves hidden controls hidden.
  await app.keyboard.press("space");
  await app.waitFor("2 / 6");
  expect(hudOpacity()).toBe(0);
  await app.press("Page 2", { position: { x: 1000, y: 400 } });
  expect(hudOpacity()).toBe(0);

  // Center click shows them again and H hides them.
  await app.press("Page 3");
  expect(hudOpacity()).toBe(1);
  await app.keyboard.press("h");
  expect(hudOpacity()).toBe(0);

  // A single Escape in windowed mode closes the book even after HUD changes.
  await app.keyboard.press("escape");
  await app.waitFor("Open a comic to start reading");

  // The welcome screen stays keyboard-operable: Return opens the selected recent book.
  await app.waitFor("Recent");
  await app.keyboard.press("enter");
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await showHud(app);
  await app.press("Close book");
  await app.waitFor("Recent");
});
