import { cleanup, effect, keymap, signal, Text, token, View } from "nsh";
import { currentWindow, Menu, type MenuItem } from "nsh/desktop";
import { Comic } from "kmviewer-native";
import { useReader } from "../reader";
import { spreadLabel } from "../spread";
import { isSettingsOpenFor, preferences } from "../store";
import { Button, IconButton } from "../ui/Button";
import { enterMotion } from "../ui/Motion";
import { curves, motion } from "../ui/tokens";
import { ContinuousViewport } from "./ContinuousViewport";
import { EpubContentsSheet } from "./EpubContentsSheet";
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
  const fullScreen = () => win.state()?.mode === "fullScreen";

  effect(() => {
    const stopMode = win.on("modeChange", () => r.hud.syncMode());
    cleanup(() => {
      stopMode();
      r.stopSpeaking();
      r.flushProgressSave();
    });
  });

  // EPUB pages are typeset to the viewport: re-typeset (debounced, keeping the
  // reading anchor) when the page box, layout or typography preferences change.
  effect(() => {
    if (!r.isEpub()) return;
    const p = preferences();
    void p.epubFontFamily;
    void p.epubFontSize;
    void p.epubLineHeight;
    void p.epubPageMargins;
    void p.epubTextAlign;
    const layout = r.settings().layout;
    const double = layout === "double" || layout === "auto";
    const scrollPct = layout === "continuous" ? Math.min(100, Math.max(50, p.webtoonPageWidth)) / 100 : 1;
    const { width, height } = size();
    if (width > 0 && height > 0) {
      r.scheduleEpubRetypeset({ width: Math.round((double ? width / 2 : width) * scrollPct), height });
    }
  });

  // Theme switches only recolor rendered EPUB pages; no re-typesetting needed.
  effect(() => {
    const theme = preferences().epubTheme;
    const book = r.currentBook();
    if (!r.isEpub() || !book) return;
    const id = setTimeout(() => {
      book.setEpubTheme(theme);
      r.refreshEpubRender();
    }, 0);
    return () => clearTimeout(id);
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
        space: idle(() => {
          if (preferences().spaceKeyAction === "toggleControls") r.hud.toggle();
          else r.stepReading(1);
        }),
        "shift+space": backwardKey,
        home: idle(r.firstPage),
        end: idle(r.lastPage),
        "1": idle(() => r.updateSettings({ layout: "single" })),
        "2": idle(() => r.updateSettings({ layout: "double" })),
        "3": idle(() => r.updateSettings({ layout: "continuous" })),
        "4": idle(() => r.updateSettings({ layout: "auto" })),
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
        // Escape unwinds one layer at a time: dialogs, popovers, overlays, text
        // selection, full screen, and only then closes the book.
        escape: () => {
          if (r.isGoToOpen() || r.isNotesOpen() || r.passwordPrompt() || isSettingsOpenFor(props.windowId)) return;
          if (r.epubFootnote()) {
            r.setEpubFootnote(null);
            return;
          }
          if (r.isDisplayOpen()) {
            r.setDisplayOpen(false);
            return;
          }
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
    onAddBookmark: () => r.addEpubBookmark(),
  };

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
      onLayout={(e) => size.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
      onContextMenu={(e) => void Menu.popup(contextMenu(), e.pagePosition)}
      onMouseMove={(e) => r.hud.pointerMove(e.position.y, size().height)}
    >
      <ReaderBackdrop />

      {r.settings().layout === "continuous" ? (
        <ContinuousViewport onToggleHud={r.hud.toggle} />
      ) : (
        <PagedViewport onToggleHud={r.hud.toggle} />
      )}

      <If when={!r.isThumbnailsOpen()}>
        <ReaderHud onClose={r.closeBook} onToggleFullScreen={props.onToggleFullScreen} epub={r.isEpub() ? epubHud : undefined} />
      </If>

      {/* Quiet reading indicators shown only while controls are hidden. */}
      <ReadingIndicators />

      {/* Quiet shortcut hint shown only on the first page while HUD is visible. */}
      <If when={r.hud.visible() && !r.isThumbnailsOpen() && r.currentPage() === 0 && r.settings().layout !== "continuous"}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-full bg-reader-hud/70 px-3 py-1" style={enterMotion("rise")}>
            <Text class="text-[11px] text-reader-muted">
              {r.settings().direction === "rtl"
                ? "Right-to-left · ← next · Space next · click center for controls"
                : "Left-to-right · → next · Space next · click center for controls"}
            </Text>
          </View>
        </View>
      </If>

      <If when={r.epubFootnote()}>
        {(note) => (
          <View
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
            onPress={() => r.setEpubFootnote(null)}
          >
            <View
              testID="epub-footnote"
              style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" }}
            >
              <View
                style={enterMotion("rise", { duration: motion.popover })}
                class="max-w-[520px] flex-row items-start gap-2 rounded-(--radius) border border-border bg-popover px-4 py-3 shadow-lg"
              >
                <Text class="flex-1 text-xs leading-relaxed text-popover-foreground">{note()}</Text>
                <IconButton icon="x" label="Close footnote" variant="ghost" class="size-6" onPress={() => r.setEpubFootnote(null)} />
              </View>
            </View>
          </View>
        )}
      </If>

      <If when={r.isFindOpen()}>
        <FindBar />
      </If>

      <If when={r.textSelection() && !r.isFindOpen()}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" }}>
          <View
            style={[
              {
                borderRadius: 9999,
                borderCurve: "continuous",
                glassEffect: "regular",
                glassTintColor: token("reader-hud"),
                backdropFilter: "blur(20px)",
              },
              enterMotion("bubble"),
            ]}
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
          <View
            style={enterMotion("rise")}
            class="rounded-full border border-reader-hud-border bg-reader-hud/90 px-3.5 py-1.5 shadow-lg"
          >
            <Text class="text-xs text-reader-foreground">{r.notice()}</Text>
          </View>
        </View>
      </If>

      <If when={r.isThumbnailsOpen()}>
        {r.isEpub() ? <EpubContentsSheet /> : <ThumbnailGrid />}
      </If>

      <GoToPageDialog />
    </View>
  );
}

/** Quiet page counter, zoom reset pill and bottom progress bar shown while the
 * floating HUD is hidden (controlled by Appearance preferences). */
function ReadingIndicators() {
  const r = useReader();
  const quiet = () => !r.hud.visible() && !r.isThumbnailsOpen() && !r.isFindOpen();
  const rtl = () => r.settings().direction === "rtl";
  const total = () => r.bookInfo()?.pageCount ?? 0;
  const pageText = () => {
    const count = total();
    if (count <= 0) return "";
    if (r.settings().layout === "continuous") return `${r.currentPage() + 1} / ${count}`;
    return `${spreadLabel(r.currentSpread())} / ${count}`;
  };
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
      <If when={quiet() && preferences().showPageNumber && total() > 0}>
        <View
          testID="reader-page-indicator"
          style={[{ position: "absolute", pointerEvents: "none" }, enterMotion("rise")]}
          class={`rounded-full bg-reader-hud/65 px-2.5 py-0.5 ${
            preferences().showProgressBar ? "bottom-3" : "bottom-2.5"
          } ${rtl() ? "left-4" : "right-4"}`}
        >
          <Text class="text-[11px] font-medium text-reader-muted" style={{ fontVariant: ["tabular-nums"] }}>
            {pageText()}
          </Text>
        </View>
      </If>

      <If when={quiet() && zoomed()}>
        <View
          style={[{ position: "absolute" }, enterMotion("rise")]}
          class={`${preferences().showProgressBar ? "bottom-3" : "bottom-2.5"} ${rtl() ? "right-4" : "left-4"}`}
        >
          <View
            testID="reader-zoom-indicator"
            role="button"
            accessibilityLabel="Reset zoom"
            onPress={r.resetZoom}
            style={{
              borderCurve: "continuous",
              transitionProperty: "background-color, transform",
              transitionDuration: motion.press,
              transitionTimingFunction: curves.standard,
            }}
            class="rounded-full border border-reader-hud-border bg-reader-hud/80 px-2.5 py-0.5 hover:bg-reader-hud-hover active:scale-95"
          >
            <Text class="text-[11px] font-medium text-reader-foreground" style={{ fontVariant: ["tabular-nums"] }}>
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
