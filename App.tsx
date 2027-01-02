import { effect, mount, platform, Text, untracked, View } from "nsh";
import { Application, currentWindow, displays, isAvailable, Menu, type MenuItem, titleBar, Window } from "nsh/desktop";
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
  rememberFullScreen,
  reopenMainWindow,
  resolveLaunchPath,
  setActiveWindow,
  setSettingsOpen,
  updatePreferences,
} from "./src/store";
import { dockMenuItems } from "./src/dockMenu";
import { KeyboardShortcutsOverlay } from "./src/components/KeyboardShortcutsOverlay";
import { NotesDialog } from "./src/components/NotesDialog";
import { OpenProgress } from "./src/components/OpenProgress";
import { PasswordDialog } from "./src/components/PasswordDialog";
import { ReaderView } from "./src/components/ReaderView";
import { SettingsDialog } from "./src/components/SettingsDialog";
import { WelcomeView } from "./src/components/WelcomeView";
import { enterMotion } from "./src/ui/Motion";
import { iconSvgUri } from "./src/ui/tokens";
import { fitWindowToBook } from "./src/windowFit";

const mac = platform.os === "macos";
const READER_MIN_SIZE = { width: 560, height: 420 };

/** Closes the focused window, first dismissing any dialog open inside it. */
function closeActiveWindow() {
  const list = readerWindows();
  if (list.length === 0) return;
  const id = activeWindowId();
  if (isSettingsOpenFor(id)) {
    setSettingsOpen(false);
    return;
  }
  const r = activeReader();
  if (r.isGoToOpen()) {
    r.setGoToOpen(false);
    return;
  }
  if (r.isNotesOpen()) {
    r.setNotesOpen(false);
    return;
  }
  if (r.passwordPrompt()) {
    r.cancelPassword();
    return;
  }
  if (r.isShortcutsOpen()) {
    r.setShortcutsOpen(false);
    return;
  }
  Window.get(id)?.close();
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

    // Opening a file from Finder also fires `reopen` first; defer a tick so
    // `openFiles` opens the book window directly without flashing a placeholder.
    let reopenTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelPendingReopen = () => {
      if (reopenTimer !== null) clearTimeout(reopenTimer);
      reopenTimer = null;
    };

    const stopReopen = Application.on("reopen", () => {
      if (!isAppReady()) return;
      cancelPendingReopen();
      reopenTimer = setTimeout(() => {
        reopenTimer = null;
        reopenMainWindow();
      }, 0);
    });
    const stopOpen = Application.on("openFiles", ({ paths }) => {
      cancelPendingReopen();
      for (const p of paths) openPath(p);
    });
    const stopSecond = Application.on("secondInstance", ({ args, cwd }) => {
      const arg = args.find((a) => !a.startsWith("-"));
      if (arg) {
        cancelPendingReopen();
        openPath(resolveLaunchPath(arg, cwd));
      } else if (isAppReady()) {
        reopenMainWindow();
      }
    });
    const stopQuit = Application.on("quit", () => flushAllSessions());

    void bootstrapApp().then(() => {
      for (const p of pending.splice(0)) openInPreferredWindow(p);
    });

    return () => {
      cancelPendingReopen();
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
        ? recents.map((b) => ({ label: b.title, icon: iconSvgUri("bookOpen"), onSelect: () => openInPreferredWindow(b.path) }))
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
        icon: iconSvgUri("appWindow"),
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
          { label: "Check for Updates…", icon: iconSvgUri("download"), onSelect: () => void promptForUpdate() },
          { type: "separator" },
          { label: "Settings…", icon: iconSvgUri("settings"), shortcut: "mod+,", onSelect: () => setSettingsOpen(true) },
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
          { label: "New Window", icon: iconSvgUri("appWindow"), shortcut: "mod+n", onSelect: () => openNewWindow() },
          { type: "separator" },
          { label: "Open File…", icon: iconSvgUri("file"), shortcut: "mod+o", onSelect: () => void pickAndOpenFile() },
          { label: "Open Folder…", icon: iconSvgUri("folderOpen"), shortcut: "mod+shift+o", onSelect: () => void pickAndOpenFolder() },
          { label: "Open Recent", icon: iconSvgUri("history"), submenu: recentItems },
          { type: "separator" },
          ...(!isPages
            ? [{ label: "Export Page…", icon: iconSvgUri("download"), shortcut: "mod+s", disabled: true } as MenuItem]
            : spreadPages.length > 1
              ? spreadPages.map((p) => ({
                  label: `Export Page ${p + 1}…`,
                  icon: iconSvgUri("download"),
                  onSelect: () => void r.exportPage(p),
                }))
              : [
                  {
                    label: "Export Page…",
                    icon: iconSvgUri("download"),
                    shortcut: "mod+s",
                    onSelect: () => void r.exportPage(spreadPages[0] ?? page),
                  },
                ]),
          {
            label: "Copy Page Image",
            icon: iconSvgUri("copy"),
            shortcut: "mod+shift+c",
            disabled: !isPages,
            onSelect: () => void r.copyPageImage(spreadPages[0] ?? page),
          },
          { type: "separator" },
          { label: "Hide Page", icon: iconSvgUri("eyeOff"), shortcut: "mod+backspace", disabled: !isPages, onSelect: r.hideCurrentPage },
          {
            label: hiddenCount > 0 ? `Unhide All Pages (${hiddenCount})` : "Unhide All Pages",
            icon: iconSvgUri("eye"),
            disabled: !isPages || hiddenCount === 0,
            onSelect: r.unhideAllPages,
          },
          { type: "separator" },
          { label: "Book Info & Notes…", icon: iconSvgUri("info"), shortcut: "mod+i", disabled: !open, onSelect: () => r.setNotesOpen(true) },
          { label: "Show in File Manager", icon: iconSvgUri("folderOpen"), disabled: !open, onSelect: r.revealCurrentBook },
          { type: "separator" },
          { label: "Close Window", icon: iconSvgUri("x"), shortcut: "mod+w", disabled: list.length === 0, onSelect: closeActiveWindow },
          ...(mac
            ? []
            : [
                { type: "separator" } as const,
                { label: "Settings…", icon: iconSvgUri("settings"), shortcut: "mod+,", onSelect: () => setSettingsOpen(true) } as const,
                { label: "Check for Updates…", icon: iconSvgUri("download"), onSelect: () => void promptForUpdate() } as const,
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
            icon: iconSvgUri("copy"),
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
                  icon: iconSvgUri("search"),
                  shortcut: "mod+f",
                  disabled: !open,
                  onSelect: () => r.setFindOpen(true),
                } as const,
                { label: "Stop Speaking", icon: iconSvgUri("volume"), onSelect: r.stopSpeaking } as const,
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
            icon: iconSvgUri("layers"),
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
            icon: iconSvgUri("bookOpen"),
            checked: s.coverAlone,
            disabled: !isPages || (s.layout !== "double" && s.layout !== "auto"),
            onSelect: () => r.updateSettings({ coverAlone: !r.settings().coverAlone }),
          },
          {
            label: "Filename Encoding",
            icon: iconSvgUri("fileText"),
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
            icon: iconSvgUri("fit"),
            submenu: [
              { label: "Fit Page", checked: s.fit === "page", onSelect: () => r.updateSettings({ fit: "page" }) },
              { label: "Fit Width", checked: s.fit === "width", onSelect: () => r.updateSettings({ fit: "width" }) },
              { label: "Fit Height", checked: s.fit === "height", onSelect: () => r.updateSettings({ fit: "height" }) },
              { label: "Original Size", checked: s.fit === "original", onSelect: () => r.updateSettings({ fit: "original" }) },
            ],
          },
          { type: "separator" },
          { label: "Zoom In", icon: iconSvgUri("zoomIn"), shortcut: "mod+plus", disabled: !open || r.isEpub(), onSelect: r.zoomIn },
          { label: "Zoom Out", icon: iconSvgUri("zoomOut"), shortcut: "mod+minus", disabled: !open || r.isEpub(), onSelect: r.zoomOut },
          { label: "Actual Fit", icon: iconSvgUri("fit"), shortcut: "mod+0", disabled: !open || r.isEpub(), onSelect: r.resetZoom },
          { type: "separator" },
          { label: "Rotate Left", icon: iconSvgUri("rotateCcw"), shortcut: "mod+l", disabled: !isPages, onSelect: r.rotateLeft },
          { label: "Rotate Right", icon: iconSvgUri("rotateCw"), shortcut: "mod+r", disabled: !isPages, onSelect: r.rotateRight },
          { label: "No Rotation", shortcut: "\\", disabled: !open || s.rotation === 0, onSelect: r.resetRotation },
          { type: "separator" },
          { label: "Thumbnail Overview", icon: iconSvgUri("layoutGrid"), shortcut: "mod+t", disabled: !open, onSelect: r.toggleThumbnails },
          { label: "Image Loupe", icon: iconSvgUri("search"), shortcut: "mod+u", checked: open && r.isLoupeActive(), disabled: !open, onSelect: r.toggleLoupe },
          { type: "separator" },
          {
            label: "Keyboard Shortcuts",
            icon: iconSvgUri("keyboard"),
            shortcut: "shift+/",
            when: "notEditing",
            disabled: list.length === 0,
            onSelect: r.toggleShortcuts,
          },
          { type: "separator" },
          { role: "toggleFullScreen" },
        ],
      },
      {
        label: "Go",
        submenu: [
          { label: "Previous Page", icon: iconSvgUri("chevronLeft"), shortcut: "pageup", disabled: !open || page <= 0, onSelect: () => r.stepReading(-1) },
          { label: "Next Page", icon: iconSvgUri("chevronRight"), shortcut: "pagedown", disabled: !open || page >= total - 1, onSelect: () => r.stepReading(1) },
          { label: "Toggle Reading Direction", icon: iconSvgUri("arrowLeftRight"), shortcut: "r", disabled: !open, onSelect: r.toggleDirection },
          {
            label: "Shift One Page Left",
            icon: iconSvgUri("chevronLeft"),
            shortcut: "mod+left",
            disabled: !isPages || (s.layout !== "double" && s.layout !== "auto"),
            onSelect: () => r.shiftVisual("left"),
          },
          {
            label: "Shift One Page Right",
            icon: iconSvgUri("chevronRight"),
            shortcut: "mod+right",
            disabled: !isPages || (s.layout !== "double" && s.layout !== "auto"),
            onSelect: () => r.shiftVisual("right"),
          },
          { type: "separator" },
          { label: "First Page", icon: iconSvgUri("chevronFirst"), shortcut: "home", disabled: !open || page <= 0, onSelect: r.firstPage },
          { label: "Last Page", icon: iconSvgUri("chevronLast"), shortcut: "end", disabled: !open || page >= total - 1, onSelect: r.lastPage },
          { label: "Go to Page…", icon: iconSvgUri("hash"), shortcut: "mod+g", disabled: !open, onSelect: () => r.setGoToOpen(true) },
        ],
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          ...(windowItems.length > 1 ? [{ type: "separator" } as const, ...windowItems] : []),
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
  // `main` opened with a starting book is restoring the last session, where
  // `restoreBounds` already put it back where the user left it.
  const startsAsReader = props.initialPath !== null;
  const growOnly = !startsAsReader;
  let openedPath: string | null = null;
  let fitDone = isMain && startsAsReader;
  let fitBook: unknown = null;
  let fitStartSize: { width: number; height: number } | null = null;
  let modeSettled = false;

  // Applies the remembered full-screen preference once preferences load
  // (overriding a stale `restoreBounds` mode), then lets `onModeChange`
  // record later user toggles.
  effect(() => {
    if (modeSettled || !isAppReady()) return;
    const win = Window.get(props.id);
    const mode = win?.state()?.mode;
    if (!win || !mode) return;
    if (untracked(preferences).fullScreen) {
      if (mode === "fullScreen") modeSettled = true;
      else win.setMode("fullScreen");
    } else {
      if (mode === "fullScreen") win.setMode("normal");
      else modeSettled = true;
    }
  });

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

  // Sizes the window to the first book opened in it once a page size is known
  // (immediately for PDF/EPUB, after the first header probe for image comics).
  // Maximized, full screen and user-resized windows are left alone.
  effect(() => {
    if (fitDone) return;
    const book = store.currentBook();
    if (!book) return;
    const win = Window.get(props.id);
    const state = win?.state();
    if (!win || !state || state.mode !== "normal" || state.minimized) return;
    if (fitBook !== book) {
      fitBook = book;
      fitStartSize = { ...state.bounds.size };
    }
    if (
      fitStartSize &&
      (Math.abs(state.bounds.size.width - fitStartSize.width) > 4 ||
        Math.abs(state.bounds.size.height - fitStartSize.height) > 4)
    ) {
      fitDone = true;
      return;
    }
    const sizes = store.pageSizes();
    const valid = (s?: { width: number; height: number }) => (s && s.width > 0 && s.height > 0 ? s : null);
    const pageSize =
      valid(sizes[store.currentPage()]) ?? valid(sizes[0]) ?? sizes.find((s) => s.width > 0 && s.height > 0) ?? null;
    if (!pageSize) return;
    fitDone = true;
    const allDisplays = displays();
    const workArea =
      state.display?.visibleBounds ??
      allDisplays.find((d) => d.primary)?.visibleBounds ??
      allDisplays[0]?.visibleBounds;
    if (!workArea) return;
    const settings = store.settings();
    // The reader viewport reserves a top band below the hidden title bar in
    // windowed mode, so include it in the vertical chrome when sizing to fit.
    const topInset = Math.max(56, titleBar().height);
    const target = fitWindowToBook({
      pageWidth: pageSize.width,
      pageHeight: pageSize.height,
      rotation: settings.rotation,
      layout: settings.layout,
      workArea,
      windowBounds: state.bounds,
      chrome: {
        width: state.bounds.size.width - state.contentBounds.size.width,
        height: state.bounds.size.height - state.contentBounds.size.height + topInset,
      },
      minContent: {
        width: READER_MIN_SIZE.width,
        height: READER_MIN_SIZE.height + topInset,
      },
      growOnly,
    });
    if (target) win.setBounds(target);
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
      onModeChange={({ mode }) => {
        if (modeSettled) rememberFullScreen(mode === "fullScreen");
      }}
      title="KMViewer"
      defaultSize={{ width: 1120, height: 840 }}
      defaultMode={isAppReady() && preferences().fullScreen ? "fullScreen" : undefined}
      minSize={READER_MIN_SIZE}
      restoreBounds={isMain}
      defaultPosition={isMain ? undefined : "center"}
      // Hidden title bar: macOS insets traffic lights equally (21pt) to center
      // them on the 36pt capsules; Windows keeps its caption buttons flush with
      // the top-right corner so their hover fills stay full-height and native.
      titleBar={
        mac ? { style: "hidden", height: 56, controlsOffset: { x: 21, y: 21 } } : { style: "hidden", height: 56 }
      }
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
            style={enterMotion()}
            class="rounded-(--radius) border border-destructive bg-popover px-4 py-2 shadow-lg"
          >
            <Text class="text-xs text-destructive">{r.loadError()}</Text>
          </View>
        </View>
      </If>

      <If when={r.isDragOver() && r.currentBook() !== null}>
        <View
          style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }, enterMotion()]}
          class="items-center justify-center border-4 border-dashed border-primary bg-reader-canvas/70"
        >
          <View class="rounded-(--radius) bg-popover px-5 py-3 shadow-lg">
            <Text class="text-sm font-medium text-popover-foreground">Drop to open comic</Text>
          </View>
        </View>
      </If>

      <If when={r.isLoading() && r.currentBook() !== null}>
        <View
          style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }, enterMotion()]}
          class="items-center justify-center bg-reader-canvas/50"
        >
          <View class="w-[300px] rounded-(--radius) border border-border bg-popover px-4 py-3 shadow-lg">
            <OpenProgress tone="reader" testID="open-progress" />
          </View>
        </View>
      </If>

      <KeyboardShortcutsOverlay />
      <SettingsDialog open={isSettingsOpenFor(props.windowId)} onOpenChange={setSettingsOpen} />
      <PasswordDialog />
      <NotesDialog />
    </View>
    </View>
  );
}

mount(() => <Root />);
