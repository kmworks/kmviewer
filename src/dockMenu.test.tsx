import { expect, test } from "nsh/test";
import type { RecentBook } from "kmviewer-native";
import { DOCK_RECENT_LIMIT, dockMenuItems } from "./dockMenu";

function book(i: number): RecentBook {
  return {
    path: `/books/vol-${i}.cbz`,
    title: `Vol ${i}`,
    format: "cbz",
    pageCount: 10,
    lastPage: 0,
    updatedAt: i,
    coverPath: "",
  };
}

test("Dock menu offers quick open actions and recent books", () => {
  const calls: string[] = [];
  const items = dockMenuItems([book(1), book(2)], {
    openFile: () => calls.push("file"),
    openFolder: () => calls.push("folder"),
    newWindow: () => calls.push("new"),
    openRecent: (path) => calls.push(`recent:${path}`),
  });

  const labels = items.map((item) => ("label" in item ? item.label : "---"));
  expect(labels).toEqual(["Open File…", "Open Folder…", "New Window", "---", "Recent", "Vol 1", "Vol 2"]);

  for (const item of items) {
    if ("onSelect" in item && !item.disabled) item.onSelect?.();
  }
  expect(calls).toEqual(["file", "folder", "new", "recent:/books/vol-1.cbz", "recent:/books/vol-2.cbz"]);
});

test("Dock menu caps recents and shows a placeholder when empty", () => {
  const many = Array.from({ length: DOCK_RECENT_LIMIT + 5 }, (_, i) => book(i + 1));
  const items = dockMenuItems(many, {
    openFile: () => {},
    openFolder: () => {},
    newWindow: () => {},
    openRecent: () => {},
  });
  const recentTitles = items.flatMap((item) => ("label" in item && item.label?.startsWith("Vol ") ? [item.label] : []));
  expect(recentTitles.length).toBe(DOCK_RECENT_LIMIT);
  expect(recentTitles[0]).toBe("Vol 1");

  const empty = dockMenuItems([], { openFile: () => {}, openFolder: () => {}, newWindow: () => {}, openRecent: () => {} });
  const last = empty[empty.length - 1];
  expect(last && "label" in last && last.label).toBe("No Recent Books");
  expect(last && "disabled" in last && last.disabled).toBe(true);
});
