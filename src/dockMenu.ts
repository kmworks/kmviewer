// macOS Dock icon menu: quick open actions and the most recent books.

import type { MenuItem } from "nsh/desktop";
import type { RecentBook } from "kmviewer-native";
import { openInPreferredWindow, openNewWindow, pickAndOpenFile, pickAndOpenFolder } from "./store";

export const DOCK_RECENT_LIMIT = 10;

export interface DockMenuActions {
  openFile: () => void;
  openFolder: () => void;
  newWindow: () => void;
  openRecent: (path: string) => void;
}

const defaultActions: DockMenuActions = {
  openFile: () => void pickAndOpenFile(),
  openFolder: () => void pickAndOpenFolder(),
  newWindow: () => {
    openNewWindow();
  },
  openRecent: (path) => openInPreferredWindow(path),
};

/** Items shown above the system section of the Dock icon's menu. */
export function dockMenuItems(
  recents: readonly RecentBook[],
  actions: DockMenuActions = defaultActions,
): MenuItem[] {
  const recent = recents.slice(0, DOCK_RECENT_LIMIT);
  return [
    { label: "Open File…", onSelect: actions.openFile },
    { label: "Open Folder…", onSelect: actions.openFolder },
    { label: "New Window", onSelect: actions.newWindow },
    { type: "separator" },
    ...(recent.length > 0
      ? [
          { label: "Recent", disabled: true } as MenuItem,
          ...recent.map(
            (book): MenuItem => ({
              label: book.title,
              onSelect: () => actions.openRecent(book.path),
            }),
          ),
        ]
      : [{ label: "No Recent Books", disabled: true } as MenuItem]),
  ];
}
