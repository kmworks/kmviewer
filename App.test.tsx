// End-to-end headless tests: the real `kmviewer-native` Rust engine opens a
// CBZ fixture dropped onto the window, and the reader turns pages, switches
// spreads and jumps through the dialog.
import { expect, open, test } from "nsh/test";
import * as path from "path";

function sampleCbzUri(): string {
  const full = path.resolve("tests/fixtures/sample.cbz").replace(/\\/g, "/");
  const withLeadingSlash = full.startsWith("/") ? full : `/${full}`;
  return `file://${withLeadingSlash.split("/").map(encodeURIComponent).join("/")}`;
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
  await app.waitFor("sample");

  // Earlier runs may have saved progress for the deterministic fixture; start
  // from page 1 in single-page RTL regardless.
  await app.press("Single page (1)");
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
  await app.press("Continuous scroll (3)");
  await app.waitFor("5 / 5");

  // Close returns to the welcome screen with the book in Recent.
  await app.press("Close book (Esc)");
  await app.waitFor("Recent");
  await app.waitFor("Page 5 of 5");
});
