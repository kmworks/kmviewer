// Drag-selection tests. The headless engine's `drag` does not deliver
// mouse-move events mid-drag, so these only assert on a real platform host
// (`nsh test --target macos`); headless runs skip them.
import { expect, open, test } from "nsh/test";
import * as path from "path";

function fixtureUri(name: string): string {
  const full = path.resolve(`tests/fixtures/${name}`).replace(/\\/g, "/");
  const withLeadingSlash = full.startsWith("/") ? full : `/${full}`;
  return `file://${withLeadingSlash.split("/").map(encodeURIComponent).join("/")}`;
}

/** True on a real platform host (`--target macos`); headless draws nothing. */
async function onRealBackend(app: Awaited<ReturnType<typeof open>>): Promise<boolean> {
  try {
    await app.screenshot(null);
    return true;
  } catch {
    return false;
  }
}

test("text EPUB: drag selection follows the pointer and zoom stays disabled", async () => {
  const app = await open("../../App.tsx", { width: 1120, height: 840, platform: "macos" });
  try {
    if (!(await onRealBackend(app))) return;
    await app.dropFiles("id:app-root", [fixtureUri("novel.epub")]);
    await app.waitFor("id:reader-hud-tools");
    await app.keyboard.press("home");
    await app.keyboard.press("space");
    await app.keyboard.press("space");
    await app.waitFor("Chapter Two");
    await app.wait(900);

    // Reflowable EPUBs resize through font size, never page zoom.
    await app.keyboard.press("mod+plus");
    await app.wait(200);
    expect(app.shows("id:reader-zoom-indicator")).toBe(false);

    // Anchor the drag on a real text line via a Find highlight, then drag
    // 220pt across it: the selection must keep growing past the tap slop
    // instead of aborting after a couple of characters.
    await app.keyboard.press("mod+f");
    await app.waitFor("id:find-bar");
    await app.type("Find in book", "quick");
    await app.waitFor("id:text-find-highlight >> nth=0");
    await app.wait(300);
    await app.drag("id:text-find-highlight >> nth=0", { x: 220, y: 0 });
    await app.wait(300);
    expect(app.count("id:text-selection-highlight")).toBe(1);

    // The action pill appears once Find closes, and Clear drops the selection.
    await app.keyboard.press("escape");
    await app.waitFor("Copy");
    await app.press("Clear");
    await app.waitUntil(() => app.count("id:text-selection-highlight") === 0);
    await app.waitFor("3 / 4 · 67%");
  } finally {
    await app.keyboard.press("escape");
    await app.wait(300);
  }
});
