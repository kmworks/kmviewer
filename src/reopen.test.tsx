// Headless-only: `app.reopen()` simulates the macOS Dock reopen event, which
// `nsh test --target` does not support yet.
import { expect, open, test } from "nsh/test";
import * as path from "path";

test("reopens a placeholder window from the Dock after Escape closed it", async () => {
  const app = await open("../App.tsx", { width: 1120, height: 840, platform: "macos" });
  // Parallel test files share the on-disk store, so a book left open by an
  // earlier run may be restored here; Escape closes its window directly.
  await app.waitFor("id:app-root");
  if (app.shows("id:reader-hud-tools")) {
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.windowIds().length === 0);
    await app.reopen();
  }
  await app.waitFor("Open a comic to start reading");

  await app.keyboard.press("escape");
  await app.waitUntil(() => app.windowIds().length === 0);

  await app.reopen();
  await app.waitFor("Open a comic to start reading");
  expect(app.windowIds().length).toBe(1);
});

function portraitUri(): string {
  const full = path.resolve("tests/fixtures/portrait.cbz").replace(/\\/g, "/");
  const withLeadingSlash = full.startsWith("/") ? full : `/${full}`;
  return `file://${withLeadingSlash.split("/").map(encodeURIComponent).join("/")}`;
}

test("reopening a window after closing all windows keeps the reader live", async () => {
  const app = await open("../App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.waitFor("id:app-root");
  await app.dropFiles("id:app-root", [portraitUri()]);
  await app.waitFor("id:reader-hud-tools");
  await app.waitFor("portrait");
  await app.keyboard.press("1");
  await app.keyboard.press("\\");
  await app.keyboard.press("home");
  await app.waitFor("1 / 6");
  await app.keyboard.press("space");
  await app.waitFor("2 / 6");

  // Escape closes the reader window rather than returning to a hub.
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.windowIds().length === 0);

  await app.reopen();
  await app.waitFor("Recent");
  await app.press("portrait, Page 2 of 6");
  await app.waitFor("2 / 6");
  await app.waitFor("Page 2");
  expect(app.shows("– / 6")).toBe(false);
  await app.keyboard.press("space");
  await app.waitFor("3 / 6");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.windowIds().length === 0);
  await app.wait(350);
});
