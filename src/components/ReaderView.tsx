import { cleanup, effect, keymap, signal, Text, token, View } from "nsh";
import { currentWindow, Menu, type MenuItem } from "nsh/desktop";
import { Comic } from "kmviewer-native";
import { useReader } from "../reader";
import { isSettingsOpenFor } from "../store";
import { Button } from "../ui/Button";
import { ContinuousViewport } from "./ContinuousViewport";
import { FindBar } from "./FindBar";
import { GoToPageDialog } from "./GoToPageDialog";
import { PagedViewport } from "./PagedViewport";
import { ReaderBackdrop } from "./ReaderBackdrop";
import { ReaderHud } from "./ReaderHud";
import { ThumbnailGrid } from "./ThumbnailGrid";

/** The open book: viewport, auto-hiding HUD, keyboard shortcuts and context menu. */
export function ReaderView(props: { windowId: string; onToggleFullScreen: () => void }) {
  const r = useReader();
  const win = currentWindow();
  const height = signal(0);
  const fullScreen = () => win.state()?.mode === "fullScreen";

  effect(() => {
    const stopMode = win.on("modeChange", () => r.hud.syncMode());
    cleanup(() => {
      stopMode();
      r.stopSpeaking();
      r.flushProgressSave();
    });
  });

  // ⌘C copies the Live Text selection while one exists (menu Copy does the same).
  effect(() => {
    if (!r.textSelection()) return;
    keymap.bind({ "mod+c": () => void r.copySelectedText() }, { when: "notEditing" });
  });

  // Reader keyboard shortcuts. Arrows follow reading direction; Space always
  // advances in reading order. The thumbnail overview rebinds navigation keys
  // while open, so the rest stand down then.
  effect(() => {
    const idle = (fn: () => void) => () => {
      if (!r.isThumbnailsOpen()) fn();
    };
    const forwardKey = idle(() => r.stepReading(1));
    const backwardKey = idle(() => r.stepReading(-1));
    const leftKey = idle(() => r.stepReading(r.settings().direction === "rtl" ? 1 : -1));
    const rightKey = idle(() => r.stepReading(r.settings().direction === "rtl" ? -1 : 1));
    const opts = { when: "notEditing" as const, overFocused: "pointer" as const };
    keymap.bind(
      {
        left: leftKey,
        right: rightKey,
        a: leftKey,
        d: rightKey,
        "shift+left": idle(() => r.shiftVisual("left")),
        "shift+right": idle(() => r.shiftVisual("right")),
        "mod+left": idle(() => r.shiftVisual("left")),
        "mod+right": idle(() => r.shiftVisual("right")),
        up: backwardKey,
        down: forwardKey,
        k: backwardKey,
        j: forwardKey,
        pageup: backwardKey,
        pagedown: forwardKey,
        space: forwardKey,
        "shift+space": backwardKey,
        home: idle(r.firstPage),
        end: idle(r.lastPage),
        "1": idle(() => r.updateSettings({ layout: "single" })),
        "2": idle(() => r.updateSettings({ layout: "double" })),
        "3": idle(() => r.updateSettings({ layout: "continuous" })),
        r: idle(r.toggleDirection),
        t: r.toggleThumbnails,
        "mod+t": r.toggleThumbnails,
        u: idle(r.toggleLoupe),
        "mod+u": idle(r.toggleLoupe),
        "mod+l": idle(r.rotateLeft),
        "mod+r": idle(r.rotateRight),
        "[": idle(r.rotateLeft),
        "]": idle(r.rotateRight),
        "\\": idle(r.resetRotation),
        h: idle(r.hud.toggle),
        tab: idle(r.hud.toggle),
        "mod+g": idle(() => r.setGoToOpen(true)),
        "mod+s": idle(() => void r.exportPage(r.currentSpread()?.pages[0] ?? r.currentPage())),
        "mod+shift+c": idle(() => void r.copyPageImage(r.currentSpread()?.pages[0] ?? r.currentPage())),
        "mod+backspace": idle(r.hideCurrentPage),
        "mod+delete": idle(r.hideCurrentPage),
        "mod+i": idle(() => r.setNotesOpen(true)),
        "mod+f": idle(() => {
          if (r.ocrEnabled()) r.setFindOpen(true);
        }),
        "mod+plus": idle(r.zoomIn),
        "mod+minus": idle(r.zoomOut),
        "mod+0": idle(r.resetZoom),
        f: idle(props.onToggleFullScreen),
        // Escape unwinds one layer at a time: dialogs, overlays, text
        // selection, full screen, and only then closes the book.
        escape: () => {
          if (r.isGoToOpen() || r.isNotesOpen() || r.passwordPrompt() || isSettingsOpenFor(props.windowId)) return;
          if (r.isThumbnailsOpen() || r.isFindOpen()) return;
          if (r.textSelection()) {
            r.clearTextSelection();
            return;
          }
          if (fullScreen()) {
            props.onToggleFullScreen();
            return;
          }
          r.closeBook();
        },
      },
      opts,
    );
  });

  const contextMenu = (): MenuItem[] => {
    const s = r.settings();
    const info = r.bookInfo();
    const total = info?.pageCount ?? 0;
    const selection = r.textSelection();
    return [
      ...(selection
        ? [
            { label: "Copy Text", shortcut: "mod+c", onSelect: () => void r.copySelectedText() } as MenuItem,
            { label: "Speak", onSelect: r.speakSelectedText } as MenuItem,
            { label: "Stop Speaking", onSelect: r.stopSpeaking } as MenuItem,
            { type: "separator" } as MenuItem,
          ]
        : []),
      {
        label: "Previous Page",
        shortcut: "pageup",
        disabled: r.currentPage() <= 0,
        onSelect: () => r.stepReading(-1),
      },
      {
        label: "Next Page",
        shortcut: "pagedown",
        disabled: r.currentPage() >= total - 1,
        onSelect: () => r.stepReading(1),
      },
      { label: "Go to Page…", shortcut: "mod+g", onSelect: () => r.setGoToOpen(true) },
      { type: "separator" },
      {
        label: "Layout",
        submenu: [
          { label: "Single Page", checked: s.layout === "single", onSelect: () => r.updateSettings({ layout: "single" }) },
          { label: "Double Page", checked: s.layout === "double", onSelect: () => r.updateSettings({ layout: "double" }) },
          {
            label: "Continuous Scroll",
            checked: s.layout === "continuous",
            onSelect: () => r.updateSettings({ layout: "continuous" }),
          },
        ],
      },
      {
        label: "Direction",
        submenu: [
          { label: "Right to Left (Manga)", checked: s.direction === "rtl", onSelect: () => r.updateSettings({ direction: "rtl" }) },
          { label: "Left to Right", checked: s.direction === "ltr", onSelect: () => r.updateSettings({ direction: "ltr" }) },
        ],
      },
      {
        label: "Fit",
        submenu: [
          { label: "Fit Page", checked: s.fit === "page", onSelect: () => r.updateSettings({ fit: "page" }) },
          { label: "Fit Width", checked: s.fit === "width", onSelect: () => r.updateSettings({ fit: "width" }) },
          { label: "Fit Height", checked: s.fit === "height", onSelect: () => r.updateSettings({ fit: "height" }) },
          { label: "Original Size", checked: s.fit === "original", onSelect: () => r.updateSettings({ fit: "original" }) },
        ],
      },
      ...(info && info.format !== "folder" && info.format !== "pdf"
        ? [
            {
              label: "Filename Encoding",
              submenu: Comic.supportedEncodings().map((enc) => ({
                label: enc.label,
                checked: info.encoding === enc.id,
                onSelect: () => void r.setEncoding(enc.id),
              })),
            } as MenuItem,
          ]
        : []),
      {
        label: "Rotate",
        submenu: [
          { label: "Rotate Left", shortcut: "mod+l", onSelect: r.rotateLeft },
          { label: "Rotate Right", shortcut: "mod+r", onSelect: r.rotateRight },
          { label: "No Rotation", disabled: s.rotation === 0, onSelect: r.resetRotation },
        ],
      },
      { type: "separator" },
      { label: "Thumbnail Overview", shortcut: "t", onSelect: r.toggleThumbnails },
      { label: "Image Loupe", shortcut: "u", checked: r.isLoupeActive(), onSelect: r.toggleLoupe },
      { type: "separator" },
      ...(r.currentSpread()?.pages ?? [r.currentPage()]).map((p, _i, all) => ({
        label: all.length > 1 ? `Export Page ${p + 1}…` : "Export Page…",
        shortcut: all.length > 1 ? undefined : "mod+s",
        onSelect: () => void r.exportPage(p),
      })),
      {
        label: "Copy Page Image",
        shortcut: "mod+shift+c",
        onSelect: () => void r.copyPageImage(r.currentSpread()?.pages[0] ?? r.currentPage()),
      },
      { label: "Hide Page", shortcut: "mod+backspace", onSelect: r.hideCurrentPage },
      ...(r.hiddenPageSet().size > 0
        ? [{ label: `Unhide All Pages (${r.hiddenPageSet().size})`, onSelect: r.unhideAllPages }]
        : []),
      { label: "Book Info & Notes…", shortcut: "mod+i", onSelect: () => r.setNotesOpen(true) },
      { label: "Show in File Manager", onSelect: r.revealCurrentBook },
      { type: "separator" },
      { label: "Close Book", onSelect: r.closeBook },
    ];
  };

  const pageRange = () => {
    const info = r.bookInfo();
    return info ? `${info.title} — ${r.currentPage() + 1}/${info.pageCount}` : "";
  };

  return (
    <View
      class="flex-1 bg-reader-canvas"
      style={{ cursor: r.hud.cursorHidden() ? "none" : "default" }}
      accessibilityLabel={pageRange()}
      onLayout={(e) => height.set(e.bounds.size.height)}
      onContextMenu={(e) => void Menu.popup(contextMenu(), e.pagePosition)}
      onMouseMove={(e) => r.hud.pointerMove(e.position.y, height())}
    >
      <ReaderBackdrop />

      {r.settings().layout === "continuous" ? (
        <ContinuousViewport onToggleHud={r.hud.toggle} />
      ) : (
        <PagedViewport onToggleHud={r.hud.toggle} />
      )}

      <If when={!r.isThumbnailsOpen()}>
        <ReaderHud onClose={r.closeBook} onToggleFullScreen={props.onToggleFullScreen} />
      </If>

      {/* Quiet shortcut hint shown only on the first page while HUD is visible. */}
      <If when={r.hud.visible() && !r.isThumbnailsOpen() && r.currentPage() === 0 && r.settings().layout !== "continuous"}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-full bg-reader-hud/70 px-3 py-1">
            <Text class="text-[11px] text-reader-muted">
              {r.settings().direction === "rtl"
                ? "Right-to-left · ← next · Space next · click center for controls"
                : "Left-to-right · → next · Space next · click center for controls"}
            </Text>
          </View>
        </View>
      </If>

      <If when={r.isFindOpen()}>
        <FindBar />
      </If>

      <If when={r.textSelection() && !r.isFindOpen()}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" }}>
          <View
            style={{
              borderRadius: 9999,
              borderCurve: "continuous",
              glassEffect: "regular",
              glassTintColor: token("reader-hud"),
              backdropFilter: "blur(20px)",
            }}
            class="flex-row items-center gap-1 border border-reader-hud-border bg-reader-hud/90 p-1 shadow-lg"
          >
            <Button label="Copy" icon="copy" variant="hud" size="sm" onPress={() => void r.copySelectedText()} />
            <Button label="Speak" icon="volume" variant="hud" size="sm" onPress={r.speakSelectedText} />
            <Button label="Clear" icon="x" variant="hud" size="sm" onPress={r.clearTextSelection} />
          </View>
        </View>
      </If>

      <If when={r.notice()}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-full border border-reader-hud-border bg-reader-hud/90 px-3.5 py-1.5 shadow-lg">
            <Text class="text-xs text-reader-foreground">{r.notice()}</Text>
          </View>
        </View>
      </If>

      <If when={r.isThumbnailsOpen()}>
        <ThumbnailGrid />
      </If>

      <GoToPageDialog />
    </View>
  );
}
