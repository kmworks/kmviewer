import { effect, mount, platform, signal, Text, View } from "nsh";
import { Application, currentWindow, isAvailable, Menu, type MenuItem, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import { Comic } from "kmviewer-native";
import {
  bookInfo,
  closeBook,
  copyPageImage,
  currentBook,
  currentPage,
  currentSpread,
  exportPage,
  firstPage,
  flushProgressSave,
  hiddenPageSet,
  hideCurrentPage,
  isDragOver,
  isLoading,
  isLoupeActive,
  isSettingsOpen,
  lastPage,
  loadError,
  loadPreferences,
  openBook,
  pickAndOpenFile,
  pickAndOpenFolder,
  recentBooks,
  refreshRecent,
  resetRotation,
  resetZoom,
  revealCurrentBook,
  rotateLeft,
  rotateRight,
  setDragOver,
  setEncoding,
  setGoToOpen,
  setNotesOpen,
  setSettingsOpen,
  settings,
  shiftVisual,
  stepReading,
  toggleDirection,
  toggleHud,
  toggleLoupe,
  toggleThumbnails,
  unhideAllPages,
  updateSettings,
  zoomIn,
  zoomOut,
} from "./src/store";
import { NotesDialog } from "./src/components/NotesDialog";
import { PasswordDialog } from "./src/components/PasswordDialog";
import { ReaderView } from "./src/components/ReaderView";
import { SettingsDialog } from "./src/components/SettingsDialog";
import { WelcomeView } from "./src/components/WelcomeView";

const mac = platform.os === "macos";

function resolveLaunchPath(arg: string, cwd: string): string {
  if (arg.startsWith("/") || arg.startsWith("file:") || /^[a-zA-Z]:[\\/]/.test(arg)) return arg;
  if (!cwd) return arg;
  return `${cwd.replace(/[\\/]$/, "")}/${arg}`;
}

/** App-lifetime owner of the main window: keeps listening for Dock reopens,
 * Open With and second launches while no window is open (macOS keeps the app
 * running in the Dock after its last window closes). */
function Root() {
  const mainOpen = signal(true);

  const showMainWindow = () => {
    if (mainOpen()) {
      Window.get("main")?.focus();
    } else {
      mainOpen.set(true);
    }
  };

  effect(() => {
    void refreshRecent();
    void loadPreferences();
    if (isAvailable) void promptForUpdate({ quiet: true });

    const launch = Application.launch();
    const firstArg = launch.args.find((a) => !a.startsWith("-"));
    if (firstArg) void openBook(resolveLaunchPath(firstArg, launch.cwd));

    const stopReopen = Application.on("reopen", showMainWindow);
    const stopOpen = Application.on("openFiles", ({ paths }) => {
      showMainWindow();
      if (paths[0]) void openBook(paths[0]);
    });
    const stopSecond = Application.on("secondInstance", ({ args, cwd }) => {
      showMainWindow();
      const arg = args.find((a) => !a.startsWith("-"));
      if (arg) void openBook(resolveLaunchPath(arg, cwd));
    });
    const stopQuit = Application.on("quit", () => flushProgressSave());
    return () => {
      stopReopen();
      stopOpen();
      stopSecond();
      stopQuit();
    };
  });

  return (
    <Window
      id="main"
      open={mainOpen()}
      onOpenChange={({ open }) => {
        if (!open) flushProgressSave();
        mainOpen.set(open);
      }}
      title="KMViewer"
      defaultSize={{ width: 1120, height: 840 }}
      minSize={{ width: 560, height: 420 }}
      restoreBounds={true}
      titleBar={{ style: "hidden", height: 40 }}
    >
      <App />
    </Window>
  );
}

function App() {
  const win = currentWindow();

  const toggleFullScreen = () => {
    win.setMode(win.state()?.mode === "fullScreen" ? "normal" : "fullScreen");
  };

  // Window title follows the open book.
  effect(() => {
    const info = bookInfo();
    win.set({ title: info ? `${info.title} — KMViewer` : "KMViewer" });
  });

  // Native application menu (macOS menu bar; shortcuts everywhere).
  effect(() => {
    const open = currentBook() !== null;
    const s = settings();
    const recents = recentBooks();
    const page = currentPage();
    const info = bookInfo();
    const total = info?.pageCount ?? 0;
    const canReencode = open && info !== null && info.format !== "folder" && info.format !== "pdf";

    const recentItems: MenuItem[] =
      recents.length > 0
        ? recents.map((b) => ({ label: b.title, onSelect: () => void openBook(b.path) }))
        : [{ label: "No Recent Books", disabled: true }];
    const spreadPages = currentSpread()?.pages ?? (open ? [page] : []);
    const hiddenCount = hiddenPageSet().size;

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
          { label: "Open File…", shortcut: "mod+o", onSelect: () => void pickAndOpenFile() },
          { label: "Open Folder…", shortcut: "mod+shift+o", onSelect: () => void pickAndOpenFolder() },
          { label: "Open Recent", submenu: recentItems },
          { type: "separator" },
          ...(spreadPages.length > 1
            ? spreadPages.map((p) => ({
                label: `Export Page ${p + 1}…`,
                onSelect: () => void exportPage(p),
              }))
            : [
                {
                  label: "Export Page…",
                  shortcut: "mod+s",
                  disabled: !open,
                  onSelect: () => void exportPage(spreadPages[0] ?? page),
                },
              ]),
          {
            label: "Copy Page Image",
            shortcut: "mod+shift+c",
            disabled: !open,
            onSelect: () => void copyPageImage(spreadPages[0] ?? page),
          },
          { type: "separator" },
          { label: "Hide Page", shortcut: "mod+backspace", disabled: !open, onSelect: hideCurrentPage },
          {
            label: hiddenCount > 0 ? `Unhide All Pages (${hiddenCount})` : "Unhide All Pages",
            disabled: !open || hiddenCount === 0,
            onSelect: unhideAllPages,
          },
          { type: "separator" },
          { label: "Book Info & Notes…", shortcut: "mod+i", disabled: !open, onSelect: () => setNotesOpen(true) },
          { label: "Show in File Manager", disabled: !open, onSelect: revealCurrentBook },
          { label: "Close Book", shortcut: "mod+w", disabled: !open, onSelect: closeBook },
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
        label: "View",
        submenu: [
          { label: "Single Page", shortcut: "1", checked: open && s.layout === "single", disabled: !open, onSelect: () => updateSettings({ layout: "single" }) },
          { label: "Double Page", shortcut: "2", checked: open && s.layout === "double", disabled: !open, onSelect: () => updateSettings({ layout: "double" }) },
          { label: "Continuous Scroll", shortcut: "3", checked: open && s.layout === "continuous", disabled: !open, onSelect: () => updateSettings({ layout: "continuous" }) },
          { type: "separator" },
          { label: "Right to Left (Manga)", checked: s.direction === "rtl", disabled: !open, onSelect: () => updateSettings({ direction: "rtl" }) },
          { label: "Left to Right", checked: s.direction === "ltr", disabled: !open, onSelect: () => updateSettings({ direction: "ltr" }) },
          { label: "Cover Stands Alone", checked: s.coverAlone, disabled: !open || s.layout !== "double", onSelect: () => updateSettings({ coverAlone: !settings().coverAlone }) },
          {
            label: "Filename Encoding",
            disabled: !canReencode,
            submenu: Comic.supportedEncodings().map((enc) => ({
              label: enc.label,
              checked: (info?.encoding ?? "auto") === enc.id,
              onSelect: () => void setEncoding(enc.id),
            })),
          },
          { type: "separator" },
          {
            label: "Fit",
            submenu: [
              { label: "Fit Page", checked: s.fit === "page", onSelect: () => updateSettings({ fit: "page" }) },
              { label: "Fit Width", checked: s.fit === "width", onSelect: () => updateSettings({ fit: "width" }) },
              { label: "Fit Height", checked: s.fit === "height", onSelect: () => updateSettings({ fit: "height" }) },
              { label: "Original Size", checked: s.fit === "original", onSelect: () => updateSettings({ fit: "original" }) },
            ],
          },
          { type: "separator" },
          { label: "Zoom In", shortcut: "mod+plus", disabled: !open, onSelect: zoomIn },
          { label: "Zoom Out", shortcut: "mod+minus", disabled: !open, onSelect: zoomOut },
          { label: "Actual Fit", shortcut: "mod+0", disabled: !open, onSelect: resetZoom },
          { type: "separator" },
          { label: "Rotate Left", shortcut: "mod+l", disabled: !open, onSelect: rotateLeft },
          { label: "Rotate Right", shortcut: "mod+r", disabled: !open, onSelect: rotateRight },
          { label: "No Rotation", shortcut: "\\", disabled: !open || s.rotation === 0, onSelect: resetRotation },
          { type: "separator" },
          { label: "Thumbnail Overview", shortcut: "mod+t", disabled: !open, onSelect: toggleThumbnails },
          { label: "Image Loupe", shortcut: "mod+u", checked: open && isLoupeActive(), disabled: !open, onSelect: toggleLoupe },
          { label: "Toggle Controls", shortcut: "h", disabled: !open, onSelect: toggleHud },
          { type: "separator" },
          { role: "toggleFullScreen" },
        ],
      },
      {
        label: "Go",
        submenu: [
          { label: "Previous Page", shortcut: "pageup", disabled: !open || page <= 0, onSelect: () => stepReading(-1) },
          { label: "Next Page", shortcut: "pagedown", disabled: !open || page >= total - 1, onSelect: () => stepReading(1) },
          { label: "Toggle Reading Direction", shortcut: "r", disabled: !open, onSelect: toggleDirection },
          {
            label: "Shift One Page Left",
            shortcut: "mod+left",
            disabled: !open || s.layout !== "double",
            onSelect: () => shiftVisual("left"),
          },
          {
            label: "Shift One Page Right",
            shortcut: "mod+right",
            disabled: !open || s.layout !== "double",
            onSelect: () => shiftVisual("right"),
          },
          { type: "separator" },
          { label: "First Page", shortcut: "home", disabled: !open || page <= 0, onSelect: firstPage },
          { label: "Last Page", shortcut: "end", disabled: !open || page >= total - 1, onSelect: lastPage },
          { label: "Go to Page…", shortcut: "mod+g", disabled: !open, onSelect: () => setGoToOpen(true) },
        ],
      },
      {
        label: "Window",
        submenu: [{ role: "minimize" }, { role: "zoom" }, ...(mac ? [{ type: "separator" } as const, { role: "close" } as const] : [])],
      },
    ];
    Menu.setApplicationMenu(items);
  });

  return (
    <View
      testID="app-root"
      class="flex-1 bg-reader-canvas"
      onFileDragEnter={(e) => {
        if (e.uris.length > 0) setDragOver(true);
      }}
      onFileDragLeave={() => setDragOver(false)}
      onFileDrop={(e) => {
        setDragOver(false);
        const uri = e.uris[0];
        if (uri) void openBook(Comic.pathFromUri(uri));
      }}
    >
      {currentBook() ? <ReaderView onToggleFullScreen={toggleFullScreen} /> : <WelcomeView />}

      <SettingsDialog open={isSettingsOpen()} onOpenChange={setSettingsOpen} />
      <PasswordDialog />
      <NotesDialog />

      <If when={currentBook() !== null && loadError()}>
        <View style={{ position: "absolute", top: 64, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-(--radius) border border-destructive bg-popover px-4 py-2 shadow-lg">
            <Text class="text-xs text-destructive">{loadError()}</Text>
          </View>
        </View>
      </If>

      <If when={isDragOver() && currentBook() !== null}>
        <View
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
          class="items-center justify-center border-4 border-dashed border-primary bg-reader-canvas/70"
        >
          <View class="rounded-(--radius) bg-popover px-5 py-3 shadow-lg">
            <Text class="text-sm font-medium text-popover-foreground">Drop to open comic</Text>
          </View>
        </View>
      </If>

      <If when={isLoading() && currentBook() !== null}>
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }} class="items-center justify-center bg-reader-canvas/50">
          <View class="rounded-(--radius) bg-popover px-4 py-2 shadow-lg">
            <Text class="text-xs text-popover-foreground">Opening…</Text>
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Root />);
