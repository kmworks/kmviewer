import { effect, mount, platform, Text, View } from "nsh";
import { Application, currentWindow, isAvailable, Menu, type MenuItem, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import { Comic } from "kmviewer-native";
import { ReaderContext, useReader } from "./src/reader";
import {
  activeReader,
  activeWindowId,
  bootstrapApp,
  clearWindowInitialPath,
  closeReaderWindow,
  flushAllSessions,
  getReaderStore,
  isAppReady,
  isSettingsOpenFor,
  openInPreferredWindow,
  openNewWindow,
  pickAndOpenFile,
  pickAndOpenFolder,
  preferences,
  readerWindows,
  recentBooks,
  reopenMainWindow,
  setActiveWindow,
  setSettingsOpen,
  updatePreferences,
} from "./src/store";
import { dockMenuItems } from "./src/dockMenu";
import { NotesDialog } from "./src/components/NotesDialog";
import { PasswordDialog } from "./src/components/PasswordDialog";
import { ReaderView } from "./src/components/ReaderView";
import { SettingsDialog } from "./src/components/SettingsDialog";
import { WelcomeView } from "./src/components/WelcomeView";
import { enterMotion } from "./src/ui/Motion";

const mac = platform.os === "macos";

function resolveLaunchPath(arg: string, cwd: string): string {
  if (arg.startsWith("/") || arg.startsWith("file:") || /^[a-zA-Z]:[\\/]/.test(arg)) return arg;
  if (!cwd) return arg;
  return `${cwd.replace(/[\\/]$/, "")}/${arg}`;
}

/** App-lifetime owner of every reader window: restores the last session,
 * routes Dock reopens, Open With and second launches, and keeps the
 * application menu pointed at the focused window. */
function Root() {
  effect(() => {
    if (isAvailable) void promptForUpdate({ quiet: true });

    // Files opened before the saved session finishes loading are queued so
    // session restore does not discard them.
    const pending: string[] = [];
    const openPath = (path: string) => {
      if (isAppReady()) openInPreferredWindow(path);
      else pending.push(path);
    };

    const launch = Application.launch();
    const firstArg = launch.args.find((a) => !a.startsWith("-"));
    if (firstArg) openPath(resolveLaunchPath(firstArg, launch.cwd));

    const stopReopen = Application.on("reopen", () => {
      if (isAppReady()) reopenMainWindow();
    });
    const stopOpen = Application.on("openFiles", ({ paths }) => {
      for (const p of paths) openPath(p);
    });
    const stopSecond = Application.on("secondInstance", ({ args, cwd }) => {
      const arg = args.find((a) => !a.startsWith("-"));
      if (arg) openPath(resolveLaunchPath(arg, cwd));
      else if (isAppReady()) reopenMainWindow();
    });
    const stopQuit = Application.on("quit", () => flushAllSessions());

    void bootstrapApp().then(() => {
      for (const p of pending.splice(0)) openInPreferredWindow(p);
    });

    return () => {
      stopReopen();
      stopOpen();
      stopSecond();
      stopQuit();
    };
  });

  // Native application menu (macOS menu bar; shortcuts everywhere). Items act
  // on the focused window's reader session.
  effect(() => {
    const r = activeReader();
    const open = r.currentBook() !== null;
    const isPages = open && !r.isEpub();
    const s = r.settings();
    const prefs = preferences();
    const recents = recentBooks();
    const page = r.currentPage();
    const total = r.bookInfo()?.pageCount ?? 0;
    const list = readerWindows();
    const focused = activeWindowId();

    const recentItems: MenuItem[] =
      recents.length > 0
        ? recents.map((b) => ({ label: b.title, onSelect: () => openInPreferredWindow(b.path) }))
        : [{ label: "No Recent Books", disabled: true }];
    const spreadPages = r.currentSpread()?.pages ?? (open ? [page] : []);
    const hiddenCount = r.hiddenPageSet().size;
    const info = r.bookInfo();
    const canReencode =
      isPages && info !== null && info.format !== "folder" && info.format !== "pdf" && info.format !== "epub";
    const windowItems: MenuItem[] = list.map((w) => {
      const title = getReaderStore(w.id).bookInfo()?.title ?? "KMViewer";
      return {
        label: title,
        checked: w.id === focused,
        onSelect: () => {
          setActiveWindow(w.id);
          Window.get(w.id)?.focus();
        },
      };
    });

    const items: (MenuItem | false)[] = [
      mac && {
        label: "KMViewer",
        submenu: [
          { role: "about" },
          { label: "Check for Updates…", onSelect: () => void promptForUpdate() },
          { type: "separator" },
          { label: "Settings…", shortcut: "mod+,", onSelect: () => setSettingsOpen(true) },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "showAll" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "File",
        submenu: [
          { label: "New Window", shortcut: "mod+n", onSelect: () => openNewWindow() },
          { type: "separator" },
          { label: "Open File…", shortcut: "mod+o", onSelect: () => void pickAndOpenFile() },
          { label: "Open Folder…", shortcut: "mod+shift+o", onSelect: () => void pickAndOpenFolder() },
          { label: "Open Recent", submenu: recentItems },
          { type: "separator" },
          ...(!isPages
            ? [{ label: "Export Page…", shortcut: "mod+s", disabled: true } as MenuItem]
            : spreadPages.length > 1
              ? spreadPages.map((p) => ({
                  label: `Export Page ${p + 1}…`,
                  onSelect: () => void r.exportPage(p),
                }))
              : [
                  {
                    label: "Export Page…",
                    shortcut: "mod+s",
                    onSelect: () => void r.exportPage(spreadPages[0] ?? page),
                  },
                ]),
          {
            label: "Copy Page Image",
            shortcut: "mod+shift+c",
            disabled: !isPages,
            onSelect: () => void r.copyPageImage(spreadPages[0] ?? page),
          },
          { type: "separator" },
          { label: "Hide Page", shortcut: "mod+backspace", disabled: !isPages, onSelect: r.hideCurrentPage },
          {
            label: hiddenCount > 0 ? `Unhide All Pages (${hiddenCount})` : "Unhide All Pages",
            disabled: !isPages || hiddenCount === 0,
            onSelect: r.unhideAllPages,
          },
          { type: "separator" },
          { label: "Book Info & Notes…", shortcut: "mod+i", disabled: !open, onSelect: () => r.setNotesOpen(true) },
          { label: "Show in File Manager", disabled: !open, onSelect: r.revealCurrentBook },
          { label: "Close Book", shortcut: "mod+w", disabled: !open, onSelect: r.closeBook },
          ...(mac
            ? []
            : [
                { type: "separator" } as const,
                { label: "Settings…", shortcut: "mod+,", onSelect: () => setSettingsOpen(true) } as const,
                { label: "Check for Updates…", onSelect: () => void promptForUpdate() } as const,
                { type: "separator" } as const,
                { role: "quit", label: "Exit" } as const,
              ]),
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          {
            label: "Copy",
            shortcut: "mod+c",
            onSelect: () => {
              if (r.textSelection()) void r.copySelectedText();
              else Menu.perform("copy");
            },
          },
          { role: "paste" },
          { role: "selectAll" },
          ...(r.ocrEnabled()
            ? [
                { type: "separator" } as const,
                {
                  label: "Find in Book…",
                  shortcut: "mod+f",
                  disabled: !open,
                  onSelect: () => r.setFindOpen(true),
                } as const,
                { label: "Stop Speaking", onSelect: r.stopSpeaking } as const,
              ]
            : []),
        ],
      },
      {
        label: "View",
        submenu: [
          { label: "Single Page", shortcut: "1", checked: open && s.layout === "single", disabled: !open, onSelect: () => r.updateSettings({ layout: "single" }) },
          { label: "Auto Page", shortcut: "4", checked: open && s.layout === "auto", disabled: !open, onSelect: () => r.updateSettings({ layout: "auto" }) },
          { label: "Double Page", shortcut: "2", checked: open && s.layout === "double", disabled: !open, onSelect: () => r.updateSettings({ layout: "double" }) },
          { label: "Continuous Scroll", shortcut: "3", checked: open && s.layout === "continuous", disabled: !open, onSelect: () => r.updateSettings({ layout: "continuous" }) },
          {
            label: "Page Transition",
            disabled: !open || s.layout === "continuous",
            submenu: (
              [
                ["cover", "Cover"],
                ["scroll", "Scroll"],
                ["refresh", "Refresh"],
                ["fade", "Fade"],
                ["none", "None"],
              ] as const
            ).map(([id, label]) => ({
              label,
              checked: prefs.pageTransition === id,
              onSelect: () => updatePreferences({ pageTransition: id }),
            })),
          },
          { type: "separator" },
          { label: "Right to Left (Manga)", checked: s.direction === "rtl", disabled: !open, onSelect: () => r.updateSettings({ direction: "rtl" }) },
          { label: "Left to Right", checked: s.direction === "ltr", disabled: !open, onSelect: () => r.updateSettings({ direction: "ltr" }) },
          {
            label: "Cover Stands Alone",
            checked: s.coverAlone,
            disabled: !isPages || (s.layout !== "double" && s.layout !== "auto"),
            onSelect: () => r.updateSettings({ coverAlone: !r.settings().coverAlone }),
          },
          {
            label: "Filename Encoding",
            disabled: !canReencode,
            submenu: Comic.supportedEncodings().map((enc) => ({
              label: enc.label,
              checked: (info?.encoding ?? "auto") === enc.id,
              onSelect: () => void r.setEncoding(enc.id),
            })),
          },
          { type: "separator" },
          {
            label: "Fit",
            submenu: [
              { label: "Fit Page", checked: s.fit === "page", onSelect: () => r.updateSettings({ fit: "page" }) },
              { label: "Fit Width", checked: s.fit === "width", onSelect: () => r.updateSettings({ fit: "width" }) },
              { label: "Fit Height", checked: s.fit === "height", onSelect: () => r.updateSettings({ fit: "height" }) },
              { label: "Original Size", checked: s.fit === "original", onSelect: () => r.updateSettings({ fit: "original" }) },
            ],
          },
          { type: "separator" },
          { label: "Zoom In", shortcut: "mod+plus", disabled: !open || r.isEpub(), onSelect: r.zoomIn },
          { label: "Zoom Out", shortcut: "mod+minus", disabled: !open || r.isEpub(), onSelect: r.zoomOut },
          { label: "Actual Fit", shortcut: "mod+0", disabled: !open || r.isEpub(), onSelect: r.resetZoom },
          { type: "separator" },
          { label: "Rotate Left", shortcut: "mod+l", disabled: !isPages, onSelect: r.rotateLeft },
          { label: "Rotate Right", shortcut: "mod+r", disabled: !isPages, onSelect: r.rotateRight },
          { label: "No Rotation", shortcut: "\\", disabled: !open || s.rotation === 0, onSelect: r.resetRotation },
          { type: "separator" },
          { label: "Thumbnail Overview", shortcut: "mod+t", disabled: !open, onSelect: r.toggleThumbnails },
          { label: "Image Loupe", shortcut: "mod+u", checked: open && r.isLoupeActive(), disabled: !open, onSelect: r.toggleLoupe },
          { type: "separator" },
          { role: "toggleFullScreen" },
        ],
      },
      {
        label: "Go",
        submenu: [
          { label: "Previous Page", shortcut: "pageup", disabled: !open || page <= 0, onSelect: () => r.stepReading(-1) },
          { label: "Next Page", shortcut: "pagedown", disabled: !open || page >= total - 1, onSelect: () => r.stepReading(1) },
          { label: "Toggle Reading Direction", shortcut: "r", disabled: !open, onSelect: r.toggleDirection },
          {
            label: "Shift One Page Left",
            shortcut: "mod+left",
            disabled: !isPages || (s.layout !== "double" && s.layout !== "auto"),
            onSelect: () => r.shiftVisual("left"),
          },
          {
            label: "Shift One Page Right",
            shortcut: "mod+right",
            disabled: !isPages || (s.layout !== "double" && s.layout !== "auto"),
            onSelect: () => r.shiftVisual("right"),
          },
          { type: "separator" },
          { label: "First Page", shortcut: "home", disabled: !open || page <= 0, onSelect: r.firstPage },
          { label: "Last Page", shortcut: "end", disabled: !open || page >= total - 1, onSelect: r.lastPage },
          { label: "Go to Page…", shortcut: "mod+g", disabled: !open, onSelect: () => r.setGoToOpen(true) },
        ],
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          { type: "separator" },
          ...(windowItems.length > 1 ? [...windowItems, { type: "separator" } as const] : []),
          { role: "close", label: "Close Window", shortcut: "mod+shift+w" },
        ],
      },
    ];
    Menu.setApplicationMenu(items);
  });

  // Dock menu follows the recent-books list so newly opened books show up.
  effect(() => {
    if (!mac) return;
    Menu.setDockMenu(dockMenuItems(recentBooks()));
  });

  return (
    <Each of={readerWindows()} key={(w) => w.id}>
      {(w) => <ReaderWindow id={w().id} initialPath={w().path} />}
    </Each>
  );
}

function ReaderWindow(props: { id: string; initialPath: string | null }) {
  const store = getReaderStore(props.id);
  const isMain = props.id === "main";
  let openedPath: string | null = null;

  // Opens the window's starting book once it is known (immediately for new
  // windows, after session restore for `main`). Deferred out of the effect run.
  effect(() => {
    const path = props.initialPath;
    if (!path || openedPath === path) return;
    openedPath = path;
    const id = setTimeout(() => {
      clearWindowInitialPath(props.id);
      void store.openBook(path);
    }, 0);
    return () => clearTimeout(id);
  });

  return (
    <Window
      id={props.id}
      open={true}
      onOpenChange={({ open }) => {
        if (!open) closeReaderWindow(props.id);
      }}
      onFocusChange={({ focused }) => {
        if (focused) setActiveWindow(props.id);
      }}
      title="KMViewer"
      defaultSize={{ width: 1120, height: 840 }}
      minSize={{ width: 560, height: 420 }}
      restoreBounds={isMain}
      defaultPosition={isMain ? undefined : "center"}
      // Hidden title bar with the traffic lights inset equally from the top and
      // left edges (21pt), centering them at y=28 on the 36pt capsules (top: 10).
      titleBar={{ style: "hidden", height: 56, controlsOffset: { x: 21, y: 21 } }}
    >
      <ReaderContext.Provider value={store}>
        <App windowId={props.id} />
      </ReaderContext.Provider>
    </Window>
  );
}

function App(props: { windowId: string }) {
  const r = useReader();
  const win = currentWindow();

  const toggleFullScreen = () => {
    win.setMode(win.state()?.mode === "fullScreen" ? "normal" : "fullScreen");
  };

  // Window title follows the open book.
  effect(() => {
    const info = r.bookInfo();
    win.set({ title: info ? `${info.title} — KMViewer` : "KMViewer" });
  });

  return (
    <View testID={`window-${props.windowId}`} class="flex-1 bg-reader-canvas">
    <View
      testID="app-root"
      class="flex-1 bg-reader-canvas"
      onFileDragEnter={(e) => {
        if (e.uris.length > 0) r.setDragOver(true);
      }}
      onFileDragLeave={() => r.setDragOver(false)}
      onFileDrop={(e) => {
        r.setDragOver(false);
        const uri = e.uris[0];
        if (uri) void r.openBook(Comic.pathFromUri(uri));
      }}
    >
      {r.currentBook() ? (
        <ReaderView windowId={props.windowId} onToggleFullScreen={toggleFullScreen} />
      ) : (
        <WelcomeView windowId={props.windowId} />
      )}

      <If when={r.currentBook() !== null && r.loadError()}>
        <View style={{ position: "absolute", top: 64, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View
            style={enterMotion("drop")}
            class="rounded-(--radius) border border-destructive bg-popover px-4 py-2 shadow-lg"
          >
            <Text class="text-xs text-destructive">{r.loadError()}</Text>
          </View>
        </View>
      </If>

      <If when={r.isDragOver() && r.currentBook() !== null}>
        <View
          style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }, enterMotion("fade")]}
          class="items-center justify-center border-4 border-dashed border-primary bg-reader-canvas/70"
        >
          <View
            style={enterMotion("bubble")}
            class="rounded-(--radius) bg-popover px-5 py-3 shadow-lg"
          >
            <Text class="text-sm font-medium text-popover-foreground">Drop to open comic</Text>
          </View>
        </View>
      </If>

      <If when={r.isLoading() && r.currentBook() !== null}>
        <View
          style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }, enterMotion("fade")]}
          class="items-center justify-center bg-reader-canvas/50"
        >
          <View style={enterMotion("bubble")} class="rounded-(--radius) bg-popover px-4 py-2 shadow-lg">
            <Text class="text-xs text-popover-foreground">Opening…</Text>
          </View>
        </View>
      </If>

      <SettingsDialog open={isSettingsOpenFor(props.windowId)} onOpenChange={setSettingsOpen} />
      <PasswordDialog />
      <NotesDialog />
    </View>
    </View>
  );
}

mount(() => <Root />);
