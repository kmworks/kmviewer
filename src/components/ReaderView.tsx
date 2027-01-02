import { cleanup, effect, keymap, signal, Text, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Comic } from "kmviewer-native";
import { useReader } from "../reader";
import { isSettingsOpenFor, preferences, setSettingsOpen } from "../store";
import { Button, IconButton } from "../ui/Button";
import { ContextActionMenu, type MenuEntry } from "../ui/Menu";
import { enterMotion } from "../ui/Motion";
import { curves, motion } from "../ui/tokens";
import { WindowDragStrip } from "../ui/WindowDragStrip";
import { ContinuousViewport } from "./ContinuousViewport";
import { EpubContentsSheet } from "./EpubContentsSheet";
import { FootnoteBubble, ImageViewerOverlay, LinkPreviewCard } from "./EpubOverlays";
import { FindBar } from "./FindBar";
import { GoToPageDialog } from "./GoToPageDialog";
import { PagedViewport } from "./PagedViewport";
import { ReaderBackdrop } from "./ReaderBackdrop";
import { ReaderHud, type EpubHudController } from "./ReaderHud";
import { ThumbnailGrid } from "./ThumbnailGrid";

/** The open book: viewport, auto-hiding HUD, keyboard shortcuts and context menu. */
export function ReaderView(props: { windowId: string; onToggleFullScreen: () => void }) {
  const r = useReader();
  const win = currentWindow();
  const size = signal({ width: 0, height: 0 });

  effect(() => {
    const stopMode = win.on("modeChange", () => r.hud.syncMode());
    cleanup(() => {
      stopMode();
      r.stopSpeaking();
      r.flushProgressSave();
    });
  });

  // EPUB pages use a fixed card: re-typeset (debounced, keeping the reading
  // anchor) only when typography preferences or the spread gutter change.
  // Window resizes, zoom and theme switches never re-typeset — themes are
  // applied live by the GPU page shader.
  effect(() => {
    if (!r.isEpub()) return;
    const p = preferences();
    void p.epubFontFamily;
    void p.epubFontSize;
    void p.epubLineHeight;
    void p.epubPageMargins;
    void p.epubTextAlign;
    void r.settings().layout;
    void r.settings().coverAlone;
    r.scheduleEpubRetypeset();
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
    const dialogOpen = () =>
      r.isGoToOpen() || r.isNotesOpen() || r.passwordPrompt() !== null || isSettingsOpenFor(props.windowId);
    const idle = (fn: () => void) => () => {
      if (!r.isThumbnailsOpen() && !r.isShortcutsOpen() && !dialogOpen()) fn();
    };
    // `?` / `H` toggle the cheat sheet, so they stay live while it is open.
    const toggleHelp = () => {
      if (!dialogOpen()) r.toggleShortcuts();
    };
    // Apple Books model: keyboard navigation hides the floating controls at once.
    const nav = (fn: () => void) =>
      idle(() => {
        r.hud.hideForKeyboard();
        fn();
      });
    const forwardKey = nav(() => r.stepReading(1));
    const backwardKey = nav(() => r.stepReading(-1));
    const leftKey = nav(() => r.stepReading(r.settings().direction === "rtl" ? 1 : -1));
    const rightKey = nav(() => r.stepReading(r.settings().direction === "rtl" ? -1 : 1));
    const opts = { when: "notEditing" as const, overFocused: "pointer" as const };
    keymap.bind(
      {
        left: leftKey,
        right: rightKey,
        a: leftKey,
        d: rightKey,
        "shift+left": nav(() => r.shiftVisual("left")),
        "shift+right": nav(() => r.shiftVisual("right")),
        "mod+left": nav(() => r.shiftVisual("left")),
        "mod+right": nav(() => r.shiftVisual("right")),
        up: backwardKey,
        down: forwardKey,
        k: backwardKey,
        j: forwardKey,
        pageup: backwardKey,
        pagedown: forwardKey,
        space: forwardKey,
        "shift+space": backwardKey,
        home: nav(r.firstPage),
        end: nav(r.lastPage),
        "1": idle(() => r.updateSettings({ layout: "single" })),
        "2": idle(() => r.updateSettings({ layout: "double" })),
        "3": idle(() => r.updateSettings({ layout: "continuous" })),
        "4": idle(() => r.updateSettings({ layout: "auto" })),
        r: idle(r.toggleDirection),
        t: idle(r.toggleThumbnails),
        "mod+t": idle(r.toggleThumbnails),
        u: idle(r.toggleLoupe),
        "mod+u": idle(r.toggleLoupe),
        "mod+l": idle(r.rotateLeft),
        "mod+r": idle(r.rotateRight),
        "[": idle(r.rotateLeft),
        "]": idle(r.rotateRight),
        "\\": idle(r.resetRotation),
        "mod+g": idle(() => r.setGoToOpen(true)),
        "mod+s": idle(() => void r.exportPage(r.currentSpread()?.pages[0] ?? r.currentPage())),
        "mod+shift+c": idle(() => void r.copyPageImage(r.currentSpread()?.pages[0] ?? r.currentPage())),
        "mod+backspace": idle(r.hideCurrentPage),
        "mod+delete": idle(r.hideCurrentPage),
        "mod+i": idle(() => r.setNotesOpen(true)),
        "mod+,": idle(() => setSettingsOpen(true)),
        "mod+f": idle(() => {
          if (r.ocrEnabled()) r.setFindOpen(true);
        }),
        "mod+plus": idle(r.zoomIn),
        "mod+minus": idle(r.zoomOut),
        "mod+0": idle(r.resetZoom),
        f: idle(props.onToggleFullScreen),
        h: toggleHelp,
        "shift+/": toggleHelp,
        // Escape unwinds one layer at a time: dialogs (bound by `Dialog`),
        // the shortcuts overlay (bound by `KeyboardShortcutsOverlay`),
        // popovers, overlays, text selection, then closes the window in
        // either windowed or full-screen mode.
        escape: () => {
          if (dialogOpen() || r.isShortcutsOpen()) return;
          if (r.imageViewer()) {
            r.closeImageViewer();
            return;
          }
          if (r.epubFootnote()) {
            r.setEpubFootnote(null);
            return;
          }
          if (r.linkPreview()) {
            r.showLinkPreview(null);
            return;
          }
          if (r.isDisplayOpen()) {
            r.setDisplayOpen(false);
            return;
          }
          if (r.isMoreOpen()) {
            r.setMoreOpen(false);
            return;
          }
          if (r.isThumbnailsOpen() || r.isFindOpen()) return;
          if (r.textSelection()) {
            r.clearTextSelection();
            return;
          }
          win.close();
        },
      },
      opts,
    );
  });

  const chapterPages = () => {
    const toc = r.epubToc();
    const pages = toc.filter((t) => t.depth === 0 && t.chapter >= 0).map((t) => t.chapter);
    return [...new Set(pages)].sort((a, b) => a - b);
  };
  const prevChapterPage = () => {
    const cur = r.currentPage();
    const before = chapterPages().filter((p) => p < cur);
    return before.length > 0 ? before[before.length - 1] : null;
  };
  const nextChapterPage = () => {
    const cur = r.currentPage();
    return chapterPages().find((p) => p > cur) ?? null;
  };

  const epubHud: EpubHudController = {
    chapterTitle: () => r.epubChapterTitle(),
    position: () => r.currentPage(),
    totalPositions: () => r.bookInfo()?.pageCount ?? 0,
    pageLabel: () => {
      const total = r.bookInfo()?.pageCount ?? 0;
      const ratio = total > 1 ? (r.currentPage() / (total - 1)) * 100 : 100;
      const pct = total > 200 && ratio < 10 ? ratio.toFixed(1) : String(Math.round(ratio));
      return `${r.currentPage() + 1} / ${total} · ${pct}%`;
    },
    rtl: () => r.settings().direction === "rtl",
    atStart: () => r.currentPage() <= 0,
    atEnd: () => r.currentPage() >= (r.bookInfo()?.pageCount ?? 1) - 1,
    canPrevChapter: () => prevChapterPage() !== null,
    canNextChapter: () => nextChapterPage() !== null,
    onPrev: () => r.stepReading(-1),
    onNext: () => r.stepReading(1),
    onPrevChapter: () => {
      const p = prevChapterPage();
      if (p !== null) r.goToPage(p);
    },
    onNextChapter: () => {
      const p = nextChapterPage();
      if (p !== null) r.goToPage(p);
    },
    onScrub: (position) => r.goToPage(position),
    onOpenToc: () => r.toggleThumbnails(),
    onOpenFind: () => r.setFindOpen(true),
    onToggleBookmark: () => r.toggleBookmark(),
  };

  const contextMenu = (): MenuEntry[] => {
    const s = r.settings();
    const info = r.bookInfo();
    const total = info?.pageCount ?? 0;
    const selection = r.textSelection();
    return [
      ...(selection
        ? [
            { label: "Copy Text", icon: "copy", shortcut: "mod+c", onSelect: () => void r.copySelectedText() } satisfies MenuEntry,
            { label: "Speak", icon: "volume", onSelect: r.speakSelectedText } satisfies MenuEntry,
            { label: "Stop Speaking", icon: "x", onSelect: r.stopSpeaking } satisfies MenuEntry,
            { type: "separator" } satisfies MenuEntry,
          ]
        : []),
      {
        label: "Previous Page",
        icon: "chevronLeft",
        shortcut: "pageup",
        disabled: r.currentPage() <= 0,
        onSelect: () => r.stepReading(-1),
      },
      {
        label: "Next Page",
        icon: "chevronRight",
        shortcut: "pagedown",
        disabled: r.currentPage() >= total - 1,
        onSelect: () => r.stepReading(1),
      },
      { label: "Go to Page…", icon: "hash", shortcut: "mod+g", onSelect: () => r.setGoToOpen(true) },
      { type: "separator" },
      {
        label: "Layout",
        icon: "columns",
        items: [
          { label: "Single Page", icon: "file", checked: s.layout === "single", onSelect: () => r.updateSettings({ layout: "single" }) },
          { label: "Auto Page", icon: "sparkles", checked: s.layout === "auto", onSelect: () => r.updateSettings({ layout: "auto" }) },
          { label: "Double Page", icon: "columns", checked: s.layout === "double", onSelect: () => r.updateSettings({ layout: "double" }) },
          {
            label: "Continuous Scroll",
            icon: "scrollText",
            checked: s.layout === "continuous",
            onSelect: () => r.updateSettings({ layout: "continuous" }),
          },
        ],
      },
      {
        label: "Direction",
        icon: "arrowLeftRight",
        items: [
          { label: "Right to Left (Manga)", icon: "arrowLeftRight", checked: s.direction === "rtl", onSelect: () => r.updateSettings({ direction: "rtl" }) },
          { label: "Left to Right", icon: "arrowRightLeft", checked: s.direction === "ltr", onSelect: () => r.updateSettings({ direction: "ltr" }) },
        ],
      },
      {
        label: "Fit",
        icon: "fit",
        items: [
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
              icon: "fileText",
              items: Comic.supportedEncodings().map((enc) => ({
                label: enc.label,
                checked: info.encoding === enc.id,
                onSelect: () => void r.setEncoding(enc.id),
              })),
            } satisfies MenuEntry,
          ]
        : []),
      {
        label: "Rotate",
        icon: "rotateCw",
        items: [
          { label: "Rotate Left", icon: "rotateCcw", shortcut: "mod+l", onSelect: r.rotateLeft },
          { label: "Rotate Right", icon: "rotateCw", shortcut: "mod+r", onSelect: r.rotateRight },
          { label: "No Rotation", disabled: s.rotation === 0, onSelect: r.resetRotation },
        ],
      },
      { type: "separator" },
      { label: "Thumbnail Overview", icon: "layoutGrid", shortcut: "t", onSelect: r.toggleThumbnails },
      { label: "Image Loupe", icon: "zoomIn", shortcut: "u", checked: r.isLoupeActive(), onSelect: r.toggleLoupe },
      { type: "separator" },
      ...(r.currentSpread()?.pages ?? [r.currentPage()]).map((p, _i, all): MenuEntry => ({
        label: all.length > 1 ? `Export Page ${p + 1}…` : "Export Page…",
        icon: "download",
        shortcut: all.length > 1 ? undefined : "mod+s",
        onSelect: () => void r.exportPage(p),
      })),
      {
        label: "Copy Page Image",
        icon: "copy",
        shortcut: "mod+shift+c",
        onSelect: () => void r.copyPageImage(r.currentSpread()?.pages[0] ?? r.currentPage()),
      },
      { label: "Hide Page", icon: "eyeOff", shortcut: "mod+backspace", onSelect: r.hideCurrentPage },
      ...(r.hiddenPageSet().size > 0
        ? [{ label: `Unhide All Pages (${r.hiddenPageSet().size})`, icon: "eye", onSelect: r.unhideAllPages } satisfies MenuEntry]
        : []),
      { label: "Book Info & Notes…", icon: "info", shortcut: "mod+i", onSelect: () => r.setNotesOpen(true) },
      { label: "Show in File Manager", icon: "folderOpen", onSelect: r.revealCurrentBook },
    ];
  };

  const pageRange = () => {
    const info = r.bookInfo();
    return info ? `${info.title} — ${r.currentPage() + 1}/${info.pageCount}` : "";
  };

  return (
    <ContextActionMenu
      class="flex-1"
      items={contextMenu}
      trigger={
        <View
          class="flex-1 bg-reader-canvas"
          style={{ cursor: r.hud.cursorHidden() ? "none" : "default" }}
          accessibilityLabel={pageRange()}
          onLayout={(e) => size.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
          onMouseMove={(e) => r.hud.pointerMove(e.position.x, e.position.y, size().width, size().height)}
          onMouseLeave={() => r.hud.pointerLeave()}
        >
          <ReaderBackdrop />

          {r.settings().layout === "continuous" ? <ContinuousViewport /> : <PagedViewport />}

          {/* Below the HUD capsules so their buttons keep their presses. */}
          <WindowDragStrip />

          <If when={!r.isThumbnailsOpen()}>
            <ReaderHud epub={r.isEpub() ? epubHud : undefined} />
          </If>

          {/* Quiet reading indicators shown only while controls are hidden. */}
          <ReadingIndicators />

          <FootnoteBubble />
          <LinkPreviewCard />
          <ImageViewerOverlay />

          <If when={r.isFindOpen()}>
            <FindBar />
          </If>

          <If when={r.textSelection() && !r.isTextDragging() && !r.isFindOpen()}>
            <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" }}>
              <View
                style={[
                  {
                    borderRadius: 9999,
                    borderCurve: "continuous",
                    glassEffect: "regular",
                    backdropFilter: "blur(20px)",
                  },
                  enterMotion({ duration: motion.preview }),
                ]}
                class="flex-row items-center gap-1 border border-border/60 bg-popover/60 p-1 shadow-lg"
              >
                <Button label="Copy" icon="copy" variant="hud" size="sm" onPress={() => void r.copySelectedText()} />
                <Button label="Speak" icon="volume" variant="hud" size="sm" onPress={r.speakSelectedText} />
                <Button label="Clear" icon="x" variant="hud" size="sm" onPress={r.clearTextSelection} />
              </View>
            </View>
          </If>

          <If when={r.notice()}>
            <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
              <View
                style={enterMotion({ duration: motion.toast })}
                class="rounded-full border border-border/60 bg-popover/75 px-3.5 py-1.5 shadow-lg"
              >
                <Text class="text-xs text-popover-foreground">{r.notice()}</Text>
              </View>
            </View>
          </If>

          <If when={r.isThumbnailsOpen()}>
            {r.isEpub() || r.isPdf() ? <EpubContentsSheet /> : <ThumbnailGrid />}
          </If>

          <GoToPageDialog />
        </View>
      }
    />
  );
}

/** Quiet zoom reset pill and bottom progress bar shown while the bottom
 * scrubber is hidden (controlled by Appearance preferences). Page numbers live
 * on the pages themselves (`PageBadge`) or as the EPUB footer in `ReaderHud`. */
function ReadingIndicators() {
  const r = useReader();
  const quiet = () => !r.hud.visible("bottom") && !r.isThumbnailsOpen() && !r.isFindOpen();
  const rtl = () => r.settings().direction === "rtl";
  const total = () => r.bookInfo()?.pageCount ?? 0;
  const progress = () => {
    const count = total();
    if (count <= 1) return 1;
    const list = r.spreads();
    if (r.settings().layout !== "continuous" && list.length > 1) {
      return r.currentSpreadIndex() / (list.length - 1);
    }
    return Math.min(1, Math.max(0, r.currentPage() / (count - 1)));
  };
  const zoomed = () => Math.abs(r.zoom() - 1) > 0.02;

  return (
    <>
      <If when={quiet() && zoomed()}>
        <View
          style={[{ position: "absolute" }, enterMotion({ duration: motion.toast })]}
          class={`${preferences().showProgressBar ? "bottom-3" : "bottom-2.5"} ${rtl() ? "left-4" : "right-4"}`}
        >
          <View
            testID="reader-zoom-indicator"
            role="button"
            accessibilityLabel="Reset zoom"
            onPress={r.resetZoom}
            style={{
              borderCurve: "continuous",
              transitionProperty: "background-color",
              transitionDuration: motion.press,
              transitionTimingFunction: curves.standard,
            }}
            class="rounded-full border border-border/60 bg-popover/70 px-2.5 py-0.5 hover:bg-accent active:bg-accent/80"
          >
            <Text class="text-[11px] font-medium text-popover-foreground" style={{ fontVariant: ["tabular-nums"] }}>
              {`${Math.round(r.zoom() * 100)}% · Reset`}
            </Text>
          </View>
        </View>
      </If>

      <If when={quiet() && preferences().showProgressBar && total() > 1}>
        <View
          testID="reader-progress-bar"
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, pointerEvents: "none" }}
          class="bg-reader-track/30"
        >
          <View
            class="size-full bg-primary"
            style={{
              transform: [{ scaleX: progress() }],
              transformOrigin: rtl() ? "100% 50%" : "0% 50%",
              transitionProperty: "transform",
              transitionDuration: motion.hud,
              transitionTimingFunction: curves.out,
            }}
          />
        </View>
      </If>
    </>
  );
}
