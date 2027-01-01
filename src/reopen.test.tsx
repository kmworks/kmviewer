// Headless-only: `app.reopen()` simulates the macOS Dock reopen event, which
// `nsh test --target` does not support yet.
import { expect, open, test } from "nsh/test";
import * as path from "path";

test("reopens the main window from the Dock after it was closed", async () => {
  const app = await open("../App.tsx", { width: 1120, height: 840, platform: "macos" });
  // Parallel test files share the on-disk store, so a book left open by an
  // earlier run may be restored here; close it before asserting Welcome.
  await app.waitFor("id:app-root");
  if (app.shows("id:reader-hud-tools")) await app.keyboard.press("escape");
  await app.waitFor("Open a comic to start reading");

  await app.window("main").pressClose();
  expect(app.window("main").state()).toBeNull();

  await app.reopen();
  expect(app.window("main").state()).not.toBeNull();
  await app.waitFor("Open a comic to start reading");
});

function portraitUri(): string {
  const full = path.resolve("tests/fixtures/portrait.cbz").replace(/\\/g, "/");
  const withLeadingSlash = full.startsWith("/") ? full : `/${full}`;
  return `file://${withLeadingSlash.split("/").map(encodeURIComponent).join("/")}`;
}

test("reopening a window after closing all windows keeps the reader live", async () => {
  const app = await open("../App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.dropFiles("id:app-root", [portraitUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await app.keyboard.press("1");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");
  await app.keyboard.press("space");
  await app.waitFor("2 / 6");
  await app.keyboard.press("escape");
  await app.waitFor("Recent");

  await app.window("main").pressClose();
  expect(app.windowIds()).toEqual([]);
  await app.reopen();
  await app.waitFor("Recent");
  await app.press("portrait, Page 2 of 6");
  await app.waitFor("2 / 6");
  await app.waitFor("Page 2");
  expect(app.shows("– / 6")).toBe(false);
  await app.keyboard.press("space");
  await app.waitFor("3 / 6");
  await app.keyboard.press("escape");
});
