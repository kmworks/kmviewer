// Headless-only: `app.reopen()` simulates the macOS Dock reopen event, which
// `nsh test --target` does not support yet.
import { expect, open, test } from "nsh/test";

test("reopens the main window from the Dock after it was closed", async () => {
  const app = await open("../App.tsx", { width: 1120, height: 840, platform: "macos" });
  await app.waitFor("Open a comic to start reading");

  await app.window("main").pressClose();
  expect(app.window("main").state()).toBeNull();

  await app.reopen();
  expect(app.window("main").state()).not.toBeNull();
  await app.waitFor("Open a comic to start reading");
});
