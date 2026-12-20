import { cleanup, effect, keymap, Text, View } from "nsh";
import { currentWindow, Menu, type MenuItem } from "nsh/desktop";
import { Comic } from "kmviewer-native";
import {
  bookInfo,
  closeBook,
  copyPageImage,
  currentPage,
  currentSpread,
  exportPage,
  firstPage,
  flushProgressSave,
  hiddenPageSet,
  hideCurrentPage,
  hudVisible,
  isLoupeActive,
  isThumbnailsOpen,
  lastPage,
  notice,
  preferences,
  resetRotation,
  resetZoom,
  revealCurrentBook,
  rotateLeft,
  rotateRight,
  setEncoding,
  setGoToOpen,
  setHudVisible,
  setNotesOpen,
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
} from "../store";
import { ContinuousViewport } from "./ContinuousViewport";
import { GoToPageDialog } from "./GoToPageDialog";
import { PagedViewport } from "./PagedViewport";
import { ReaderBackdrop } from "./ReaderBackdrop";
import { ReaderHud } from "./ReaderHud";
import { ThumbnailGrid } from "./ThumbnailGrid";

const HUD_IDLE_MS = 2600;

/** The open book: viewport, auto-hiding HUD, keyboard shortcuts and context menu. */
export function ReaderView(props: { onToggleFullScreen: () => void }) {
  const win = currentWindow();
  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const fullScreen = () => win.state()?.mode === "fullScreen";
  const keepHudInFullScreen = () => fullScreen() && preferences().alwaysShowHudFullscreen;
  const hidePointer = () => fullScreen() && preferences().hideCursorFullscreen && !hudVisible();

  const scheduleHide = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    if (keepHudInFullScreen()) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (!keepHudInFullScreen()) setHudVisible(false);
    }, HUD_IDLE_MS);
  };

  const interact = () => {
    if (!hudVisible()) setHudVisible(true);
    scheduleHide();
  };

  effect(() => {
    scheduleHide();
    const stopMode = win.on("modeChange", () => {
      if (keepHudInFullScreen()) {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = null;
        setHudVisible(true);
      } else {
        scheduleHide();
      }
    });
    cleanup(() => {
      stopMode();
      if (hideTimer) clearTimeout(hideTimer);
      flushProgressSave();
    });
  });

  // Reader keyboard shortcuts. Arrows follow reading direction; Space always
  // advances in reading order. The thumbnail overview rebinds navigation keys
  // while open, so the rest stand down then.
  effect(() => {
    const idle = (fn: () => void) => () => {
      if (!isThumbnailsOpen()) fn();
    };
    const forwardKey = idle(() => stepReading(1));
    const backwardKey = idle(() => stepReading(-1));
    const leftKey = idle(() => stepReading(settings().direction === "rtl" ? 1 : -1));
    const rightKey = idle(() => stepReading(settings().direction === "rtl" ? -1 : 1));
    const opts = { when: "notEditing" as const, overFocused: "pointer" as const };
    keymap.bind(
      {
        left: leftKey,
        right: rightKey,
        a: leftKey,
        d: rightKey,
        "shift+left": idle(() => shiftVisual("left")),
        "shift+right": idle(() => shiftVisual("right")),
        "mod+left": idle(() => shiftVisual("left")),
        "mod+right": idle(() => shiftVisual("right")),
        up: backwardKey,
        down: forwardKey,
        k: backwardKey,
        j: forwardKey,
        pageup: backwardKey,
        pagedown: forwardKey,
        space: forwardKey,
        "shift+space": backwardKey,
        home: idle(firstPage),
        end: idle(lastPage),
        "1": idle(() => updateSettings({ layout: "single" })),
        "2": idle(() => updateSettings({ layout: "double" })),
        "3": idle(() => updateSettings({ layout: "continuous" })),
        r: idle(toggleDirection),
        t: toggleThumbnails,
        "mod+t": toggleThumbnails,
        u: idle(toggleLoupe),
        "mod+u": idle(toggleLoupe),
        "mod+l": idle(rotateLeft),
        "mod+r": idle(rotateRight),
        "[": idle(rotateLeft),
        "]": idle(rotateRight),
        "\\": idle(resetRotation),
        h: idle(toggleHud),
        tab: idle(toggleHud),
        "mod+g": idle(() => setGoToOpen(true)),
        "mod+s": idle(() => void exportPage(currentSpread()?.pages[0] ?? currentPage())),
        "mod+shift+c": idle(() => void copyPageImage(currentSpread()?.pages[0] ?? currentPage())),
        "mod+backspace": idle(hideCurrentPage),
        "mod+delete": idle(hideCurrentPage),
        "mod+i": idle(() => setNotesOpen(true)),
        "mod+plus": idle(zoomIn),
        "mod+minus": idle(zoomOut),
        "mod+0": idle(resetZoom),
        f: idle(props.onToggleFullScreen),
        escape: () => {
          if (isThumbnailsOpen()) return;
          if (hudVisible() === false) setHudVisible(true);
          else closeBook();
        },
      },
      opts,
    );
  });

  const contextMenu = (): MenuItem[] => {
    const s = settings();
    const info = bookInfo();
    const total = info?.pageCount ?? 0;
    return [
      {
        label: "Previous Page",
        shortcut: "pageup",
        disabled: currentPage() <= 0,
        onSelect: () => stepReading(-1),
      },
      {
        label: "Next Page",
        shortcut: "pagedown",
        disabled: currentPage() >= total - 1,
        onSelect: () => stepReading(1),
      },
      { label: "Go to Page…", shortcut: "mod+g", onSelect: () => setGoToOpen(true) },
      { type: "separator" },
      {
        label: "Layout",
        submenu: [
          { label: "Single Page", checked: s.layout === "single", onSelect: () => updateSettings({ layout: "single" }) },
          { label: "Double Page", checked: s.layout === "double", onSelect: () => updateSettings({ layout: "double" }) },
          {
            label: "Continuous Scroll",
            checked: s.layout === "continuous",
            onSelect: () => updateSettings({ layout: "continuous" }),
          },
        ],
      },
      {
        label: "Direction",
        submenu: [
          { label: "Right to Left (Manga)", checked: s.direction === "rtl", onSelect: () => updateSettings({ direction: "rtl" }) },
          { label: "Left to Right", checked: s.direction === "ltr", onSelect: () => updateSettings({ direction: "ltr" }) },
        ],
      },
      {
        label: "Fit",
        submenu: [
          { label: "Fit Page", checked: s.fit === "page", onSelect: () => updateSettings({ fit: "page" }) },
          { label: "Fit Width", checked: s.fit === "width", onSelect: () => updateSettings({ fit: "width" }) },
          { label: "Fit Height", checked: s.fit === "height", onSelect: () => updateSettings({ fit: "height" }) },
          { label: "Original Size", checked: s.fit === "original", onSelect: () => updateSettings({ fit: "original" }) },
        ],
      },
      ...(info && info.format !== "folder" && info.format !== "pdf"
        ? [
            {
              label: "Filename Encoding",
              submenu: Comic.supportedEncodings().map((enc) => ({
                label: enc.label,
                checked: info.encoding === enc.id,
                onSelect: () => void setEncoding(enc.id),
              })),
            } as MenuItem,
          ]
        : []),
      {
        label: "Rotate",
        submenu: [
          { label: "Rotate Left", shortcut: "mod+l", onSelect: rotateLeft },
          { label: "Rotate Right", shortcut: "mod+r", onSelect: rotateRight },
          { label: "No Rotation", disabled: s.rotation === 0, onSelect: resetRotation },
        ],
      },
      { type: "separator" },
      { label: "Thumbnail Overview", shortcut: "t", onSelect: toggleThumbnails },
      { label: "Image Loupe", shortcut: "u", checked: isLoupeActive(), onSelect: toggleLoupe },
      { type: "separator" },
      ...(currentSpread()?.pages ?? [currentPage()]).map((p, _i, all) => ({
        label: all.length > 1 ? `Export Page ${p + 1}…` : "Export Page…",
        shortcut: all.length > 1 ? undefined : "mod+s",
        onSelect: () => void exportPage(p),
      })),
      {
        label: "Copy Page Image",
        shortcut: "mod+shift+c",
        onSelect: () => void copyPageImage(currentSpread()?.pages[0] ?? currentPage()),
      },
      { label: "Hide Page", shortcut: "mod+backspace", onSelect: hideCurrentPage },
      ...(hiddenPageSet().size > 0
        ? [{ label: `Unhide All Pages (${hiddenPageSet().size})`, onSelect: unhideAllPages }]
        : []),
      { label: "Book Info & Notes…", shortcut: "mod+i", onSelect: () => setNotesOpen(true) },
      { label: "Show in File Manager", onSelect: revealCurrentBook },
      { type: "separator" },
      { label: "Close Book", onSelect: closeBook },
    ];
  };

  const pageRange = () => {
    const info = bookInfo();
    return info ? `${info.title} — ${currentPage() + 1}/${info.pageCount}` : "";
  };

  return (
    <View
      class="flex-1 bg-reader-canvas"
      style={{ cursor: hidePointer() ? "none" : "default" }}
      accessibilityLabel={pageRange()}
      onContextMenu={(e) => void Menu.popup(contextMenu(), e.pagePosition)}
      onMouseMove={(e) => {
        const y = e.pagePosition.y;
        if (y < 64) interact();
      }}
    >
      <ReaderBackdrop />

      {settings().layout === "continuous" ? (
        <ContinuousViewport onInteract={interact} />
      ) : (
        <PagedViewport onInteract={interact} />
      )}

      <If when={!isThumbnailsOpen()}>
        <ReaderHud onClose={closeBook} onToggleFullScreen={props.onToggleFullScreen} />
      </If>

      {/* Quiet shortcut hint shown only on the first page while HUD is visible. */}
      <If when={hudVisible() && !isThumbnailsOpen() && currentPage() === 0 && settings().layout !== "continuous"}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-full bg-reader-hud/70 px-3 py-1">
            <Text class="text-[11px] text-reader-muted">
              {settings().direction === "rtl"
                ? "Right-to-left · ← next · Space next · click center for controls"
                : "Left-to-right · → next · Space next · click center for controls"}
            </Text>
          </View>
        </View>
      </If>

      <If when={notice()}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-full border border-reader-hud-border bg-reader-hud/90 px-3.5 py-1.5 shadow-lg">
            <Text class="text-xs text-reader-foreground">{notice()}</Text>
          </View>
        </View>
      </If>

      <If when={isThumbnailsOpen()}>
        <ThumbnailGrid />
      </If>

      <GoToPageDialog />
    </View>
  );
}
