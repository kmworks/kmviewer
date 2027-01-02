import { cleanup, Scroll, signal, Text, View } from "nsh";
import { currentWindow, titleBar } from "nsh/desktop";
import { Comic } from "kmviewer-native";
import type { HudZone } from "../hud";
import { useReader } from "../reader";
import { activeReaderTheme } from "../readerTheme";
import { spreadLabel } from "../spread";
import { preferences, setSettingsOpen } from "../store";
import { IconButton } from "../ui/Button";
import { ActionMenu, type MenuEntry } from "../ui/Menu";
import { animatePresence, enterMotion } from "../ui/Motion";
import { Slider } from "../ui/Slider";
import { HudGlassButton, HudPill } from "../ui/Surface";
import { curves, motion } from "../ui/tokens";
import { ComicDisplayControls, EpubDisplayControls } from "./DisplayControls";
import { PageImage } from "./PageImage";

const PREVIEW_W = 96;
const PREVIEW_H = 132;

/** Navigation state and actions the HUD needs from the EPUB reader. */
export interface EpubHudController {
  chapterTitle: () => string;
  position: () => number;
  totalPositions: () => number;
  pageLabel: () => string;
  rtl: () => boolean;
  atStart: () => boolean;
  atEnd: () => boolean;
  canPrevChapter: () => boolean;
  canNextChapter: () => boolean;
  onPrev: () => void;
  onNext: () => void;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onScrub: (position: number) => void;
  onOpenToc: () => void;
  onOpenFind: () => void;
  onToggleBookmark: () => void;
}

/** Floating reader controls shared by the image, PDF and EPUB readers,
 * arranged after Apple Books: top-left and top-right capsules, bare edge
 * chevrons, a slim bottom scrubber, and a persistent quiet title / page number. */
export function ReaderHud(props: { epub?: EpubHudController }) {
  const r = useReader();
  const win = currentWindow();
  const fullScreen = () => win.state()?.mode === "fullScreen";
  // Unmounting under the thumbnail / contents sheet skips `onMouseLeave`, so
  // drop hover holds here or they would pin the controls visible on return.
  cleanup(() => r.hud.clearHolds());
  const scrub = signal<number | null>(null);
  const hover = signal<{ pageX: number; trackLeft: number } | null>(null);
  const trackWidth = signal(0);
  const info = () => r.bookInfo();
  const isEpub = () => props.epub !== undefined;
  const epub = () => props.epub!;
  const count = () => (isEpub() ? epub().totalPositions() : (info()?.pageCount ?? 0));
  const currentValue = () => (isEpub() ? epub().position() : r.currentPage());
  const rtl = () => (isEpub() ? epub().rtl() : r.settings().direction === "rtl");
  const displayOpen = () => r.isDisplayOpen();
  const paged = () => r.settings().layout !== "continuous";
  // The persistent title and EPUB footer sit directly on the reading backdrop
  // (not on glass), so their ink comes straight from the resolved reader theme.
  const backdropInk = () => {
    const p = preferences();
    return activeReaderTheme(p.readerTheme, p.colorScheme).ink;
  };

  const pageText = () => {
    const s = scrub();
    if (s !== null) return `${s + 1} / ${count()}`;
    if (isEpub()) return epub().pageLabel();
    if (r.settings().layout === "continuous") return `${r.currentPage() + 1} / ${count()}`;
    return `${spreadLabel(r.currentSpread())} / ${count()}`;
  };
  // Top shows book + chapter; the page label lives in the bottom footer (while
  // the scrubber is hidden) or the scrubber pill (while shown), never both.
  const subtitle = () => {
    if (!isEpub()) return pageText();
    return epub().chapterTitle() || pageText();
  };

  const atStart = () => {
    if (isEpub()) return epub().atStart();
    const visibleList = r.visiblePages();
    return visibleList.length === 0 || r.currentPage() <= visibleList[0];
  };
  const atEnd = () => {
    if (isEpub()) return epub().atEnd();
    const visibleList = r.visiblePages();
    if (visibleList.length === 0) return true;
    const spread = r.currentSpread();
    const last = spread ? spread.pages[spread.pages.length - 1] : r.currentPage();
    return last >= visibleList[visibleList.length - 1];
  };

  const pillHold = (zone: HudZone, key: string) => ({
    onMouseEnter: () => r.hud.hold(zone, key, true),
    onMouseLeave: () => r.hud.hold(zone, key, false),
  });

  // Maps a value fraction (0 = first page/position) to a physical track
  // position from the left; in RTL the first page sits at the right end.
  const along = (fraction: number) => (rtl() ? 1 - fraction : fraction);

  const preview = () => {
    if (isEpub()) return null;
    const total = count();
    const h = hover();
    const width = trackWidth();
    if (total <= 1 || !h || width <= 0) return null;
    const inset = 7;
    const usable = Math.max(1, width - inset * 2);
    const drag = scrub();
    const pointer = Math.min(1, Math.max(0, (h.pageX - h.trackLeft - inset) / usable));
    const fraction = drag !== null ? drag / (total - 1) : along(pointer);
    const page = drag !== null ? drag : Math.round(fraction * (total - 1));
    const centerX = h.trackLeft + inset + along(fraction) * usable;
    return { page, centerX };
  };

  const moreOpen = () => r.isMoreOpen();

  const moreItems = (): MenuEntry[] => {
    const bookInfo = info();
    const canReencode = bookInfo !== null && !["folder", "pdf", "epub"].includes(bookInfo.format);
    const spreadPages = r.currentSpread()?.pages ?? [r.currentPage()];
    if (isEpub()) {
      return [
        { label: "Book Info & Notes…", icon: "info", shortcut: "mod+i", onSelect: () => r.setNotesOpen(true) },
        { label: "Show in File Manager", icon: "folderOpen", onSelect: r.revealCurrentBook },
        { type: "separator" },
        { label: "Keyboard Shortcuts", icon: "keyboard", shortcut: "shift+/", onSelect: () => r.setShortcutsOpen(true) },
        { label: "Settings…", icon: "settings", shortcut: "mod+,", onSelect: () => setSettingsOpen(true) },
      ];
    }
    return [
      ...spreadPages.map(
        (p, _i, all): MenuEntry => ({
          label: all.length > 1 ? `Export Page ${p + 1}…` : "Export Page…",
          icon: "camera",
          shortcut: all.length > 1 ? undefined : "mod+s",
          onSelect: () => void r.exportPage(p),
        }),
      ),
      {
        label: "Copy Page Image",
        icon: "copy",
        shortcut: "mod+shift+c",
        onSelect: () => void r.copyPageImage(spreadPages[0] ?? r.currentPage()),
      },
      { label: "Hide Page", icon: "eyeOff", shortcut: "mod+backspace", onSelect: r.hideCurrentPage },
      ...(r.hiddenPageSet().size > 0
        ? ([
            { label: `Unhide All Pages (${r.hiddenPageSet().size})`, icon: "eye", onSelect: r.unhideAllPages },
          ] satisfies MenuEntry[])
        : []),
      { type: "separator" },
      { label: "Rotate Left", icon: "rotateCcw", shortcut: "mod+l", onSelect: r.rotateLeft },
      { label: "Rotate Right", icon: "rotateCw", shortcut: "mod+r", onSelect: r.rotateRight },
      ...(canReencode
        ? ([
            {
              label: "Filename Encoding",
              icon: "fileText",
              items: Comic.supportedEncodings().map(
                (enc): MenuEntry => ({
                  label: enc.label,
                  checked: bookInfo.encoding === enc.id,
                  onSelect: () => void r.setEncoding(enc.id),
                }),
              ),
            },
          ] satisfies MenuEntry[])
        : []),
      { type: "separator" },
      { label: "Book Info & Notes…", icon: "info", shortcut: "mod+i", onSelect: () => r.setNotesOpen(true) },
      { label: "Show in File Manager", icon: "folderOpen", onSelect: r.revealCurrentBook },
      { type: "separator" },
      { label: "Keyboard Shortcuts", icon: "keyboard", shortcut: "shift+/", onSelect: () => r.setShortcutsOpen(true) },
      { label: "Settings…", icon: "settings", shortcut: "mod+,", onSelect: () => setSettingsOpen(true) },
    ];
  };

  const stepPrev = () => (isEpub() ? epub().onPrev() : r.stepReading(-1));
  const stepNext = () => (isEpub() ? epub().onNext() : r.stepReading(1));
  const jumpStart = () => (isEpub() ? epub().onPrevChapter() : r.firstPage());
  const jumpEnd = () => (isEpub() ? epub().onNextChapter() : r.lastPage());
  const startDisabled = () => (isEpub() ? !epub().canPrevChapter() : atStart());
  const endDisabled = () => (isEpub() ? !epub().canNextChapter() : atEnd());
  const startLabel = () => (isEpub() ? "Previous chapter" : "First page (Home)");
  const endLabel = () => (isEpub() ? "Next chapter" : "Last page (End)");

  const commitScrub = (v: number) => {
    scrub.set(null);
    r.hud.hold("bottom", "scrub", false);
    if (isEpub()) epub().onScrub(v);
    else r.goToPage(v);
  };

  const canFind = () => isEpub() || r.ocrEnabled();
  const openFind = () => (isEpub() ? epub().onOpenFind() : r.setFindOpen(true));
  const openContents = () => (isEpub() ? epub().onOpenToc() : r.toggleThumbnails());

  const edgeChevron = (side: "left" | "right") => {
    // In RTL the left side advances in reading order, matching ← = next.
    const forward = side === "left" ? rtl() : !rtl();
    const disabled = () => (forward ? atEnd() : atStart());
    return (
      <View
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          ...(side === "left" ? { left: 10 } : { right: 10 }),
          justifyContent: "center",
          pointerEvents: "box-none",
        }}
      >
        <HudGlassButton
          testID={`reader-hud-edge-${side}`}
          visible={r.hud.visible("sides")}
          class="h-14 w-7 p-0.5"
          onMouseEnter={() => r.hud.hold("sides", `edge-${side}`, true)}
          onMouseLeave={() => r.hud.hold("sides", `edge-${side}`, false)}
        >
          <IconButton
            icon={side === "left" ? "chevronLeft" : "chevronRight"}
            label={forward ? "Next page" : "Previous page"}
            iconSize={16}
            boxClass="h-full w-full"
            tooltipDisabled={true}
            disabled={disabled()}
            onPress={forward ? stepNext : stepPrev}
          />
        </HudGlassButton>
      </View>
    );
  };

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "box-none" }}>
      {/* Optional soft scrims behind the floating controls for bright pages. */}
      <If when={preferences().controlsGradient}>
        <View
          class="bg-linear-to-b from-reader-canvas-black/60 via-reader-canvas-black/20 to-transparent"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 112,
            pointerEvents: "none",
            opacity: r.hud.visible("top") ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: motion.hud,
            transitionTimingFunction: curves.out,
          }}
        />
        <View
          class="bg-linear-to-t from-reader-canvas-black/60 via-reader-canvas-black/20 to-transparent"
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: 120,
            pointerEvents: "none",
            opacity: r.hud.visible("bottom") ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: motion.hud,
            transitionTimingFunction: curves.out,
          }}
        />
      </If>

      <If when={preview()}>
        {(p) => (
          // Outer view glides along the track; inner bubble fades in
          // (its motion owns opacity, so the two never fight).
          <View
            testID="scrubber-preview"
            style={{
              position: "absolute",
              bottom: 64,
              left: 0,
              width: PREVIEW_W,
              pointerEvents: "none",
              transform: [{ translateX: Math.round(p().centerX - PREVIEW_W / 2) }],
              transitionProperty: "transform",
              transitionDuration: motion.glide,
              transitionTimingFunction: curves.out,
            }}
          >
            <View
              style={enterMotion({ duration: motion.preview })}
              class="items-center gap-1 rounded-(--radius) border border-border bg-popover p-1.5 shadow-lg"
            >
              <View style={{ width: PREVIEW_W - 12, height: PREVIEW_H }} class="overflow-hidden rounded-[4px] bg-reader-canvas">
                <PageImage index={p().page} rotation={r.settings().rotation} fade={false} class="size-full" />
              </View>
              <Text class="text-[11px] font-medium text-popover-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                {`${p().page + 1} / ${count()}`}
              </Text>
            </View>
          </View>
        )}
      </If>

      {/* Persistent quiet title, centered below the system title bar: stays
          visible when the interactive controls hide (Apple Books style).
          Hidden in full screen for comics and PDFs, whose full-bleed pages
          have no top margin; windowed mode reserves a top band for it and
          text EPUB cards carry their own internal margins. */}
      <If when={isEpub() || !fullScreen()}>
        <View
          testID="reader-title"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            paddingTop: 12,
            alignItems: "center",
            pointerEvents: "none",
          }}
        >
          <View class="max-w-[38%] items-center gap-0.5">
            <Text class="line-clamp-1 text-center text-xs font-medium" style={{ color: backdropInk(), opacity: 0.85 }}>
              {info()?.title ?? ""}
            </Text>
            <Text
              class="line-clamp-1 text-center text-[11px]"
              style={{ color: backdropInk(), opacity: 0.65, fontVariant: ["tabular-nums"] }}
            >
              {subtitle()}
            </Text>
          </View>
        </View>
      </If>

      {/* Top-left capsule: contents / thumbnails and display. Sits beside the
          system's window controls, centered on the same line. */}
      <View style={{ position: "absolute", top: 10, left: titleBar().left + 10, pointerEvents: "box-none" }}>
        <HudPill testID="reader-hud-nav" visible={r.hud.visible("top")} {...pillHold("top", "nav")} class="p-1">
          {isEpub() ? (
            <IconButton icon="list" label="Contents & bookmarks (T)" tooltipPlacement="bottom" onPress={openContents} />
          ) : r.isPdf() ? (
            <IconButton icon="list" label="Contents (T)" tooltipPlacement="bottom" onPress={openContents} />
          ) : (
            <IconButton icon="layoutGrid" label="Thumbnail overview (T)" tooltipPlacement="bottom" onPress={openContents} />
          )}
          <IconButton
            icon={isEpub() ? "type" : "sliders"}
            label="Display options"
            tooltipPlacement="bottom"
            tooltipDisabled={displayOpen()}
            variant={displayOpen() ? "hudActive" : "hud"}
            selected={displayOpen()}
            onPress={() => r.setDisplayOpen(!displayOpen())}
          />
        </HudPill>
      </View>

      {/* Top-right capsule (find, loupe, more) + standalone bookmark circle for books. */}
      <View
        style={{
          position: "absolute",
          top: 10,
          right: titleBar().right + 10,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          pointerEvents: "box-none",
        }}
      >
        <HudPill visible={r.hud.visible("top")} testID="reader-hud-tools" {...pillHold("top", "tools")} class="p-1">
          <If when={canFind()}>
            <IconButton icon="search" label="Find in book (⌘F)" tooltipPlacement="bottom" onPress={openFind} />
          </If>
          <If when={!isEpub() && !r.isPdf()}>
            <IconButton
              icon="zoomIn"
              label="Image loupe (U)"
              tooltipPlacement="bottom"
              variant={r.isLoupeActive() ? "hudActive" : "hud"}
              selected={r.isLoupeActive()}
              onPress={r.toggleLoupe}
            />
          </If>
          <ActionMenu
            testID="reader-more-menu"
            open={moreOpen()}
            onOpenChange={(open) => r.setMoreOpen(open)}
            align="end"
            placement="bottom"
            items={moreItems}
            trigger={
              <IconButton
                icon="moreHorizontal"
                label="More actions"
                tooltipPlacement="bottom"
                tooltipDisabled={moreOpen()}
                variant={moreOpen() ? "hudActive" : "hud"}
                selected={moreOpen()}
              />
            }
          />
        </HudPill>
        <If when={isEpub() || r.isPdf()}>
          <HudGlassButton
            testID="reader-hud-bookmark"
            visible={r.hud.visible("top")}
            class="size-9 p-1"
            {...pillHold("top", "bookmark")}
          >
            <IconButton
              icon="bookmark"
              iconFilled={r.isCurrentPageBookmarked()}
              label={r.isCurrentPageBookmarked() ? "Remove Bookmark" : "Add Bookmark"}
              tooltipPlacement="bottom"
              variant={r.isCurrentPageBookmarked() ? "hudActive" : "hud"}
              selected={r.isCurrentPageBookmarked()}
              onPress={() => (isEpub() ? epub().onToggleBookmark() : r.toggleBookmark())}
            />
          </HudGlassButton>
        </If>
      </View>

      {/* Bare edge chevrons for single-step paging (mirrored in RTL). */}
      <If when={paged()}>
        {edgeChevron("left")}
        {edgeChevron("right")}
      </If>

      {/* Bottom-center slim scrubber: jump to ends / chapters, track, page label. */}
      <View
        style={{
          position: "absolute",
          left: 10,
          right: 10,
          bottom: 10,
          alignItems: "center",
          pointerEvents: "box-none",
        }}
      >
        <HudPill
          testID="reader-hud-scrubber"
          visible={r.hud.visible("bottom")}
          {...pillHold("bottom", "scrubber")}
          class="w-[480px] max-w-full p-1.5"
        >
          <IconButton
            icon="chevronsLeft"
            label={rtl() ? endLabel() : startLabel()}
            disabled={rtl() ? endDisabled() : startDisabled()}
            onPress={rtl() ? jumpEnd : jumpStart}
          />
          <View
            class="flex-1 mx-1"
            style={{ direction: rtl() ? "rtl" : "ltr" }}
            onLayout={(e) => trackWidth.set(e.bounds.size.width)}
            onMouseMove={(e) =>
              hover.set({
                pageX: e.pagePosition.x,
                trackLeft: e.pagePosition.x - e.position.x,
              })
            }
            onMouseLeave={() => {
              if (hover() !== null && scrub() === null) animatePresence({ enter: motion.preview, exit: 90 });
              hover.set(null);
            }}
          >
            <Slider
              min={0}
              max={Math.max(0, count() - 1)}
              value={scrub() ?? currentValue()}
              disabled={count() <= 1}
              tone="surface"
              accessibilityLabel="Page"
              onChange={(v) => {
                scrub.set(v);
                r.hud.hold("bottom", "scrub", true);
              }}
              onChangeEnd={commitScrub}
            />
          </View>
          <IconButton
            icon="chevronsRight"
            label={rtl() ? startLabel() : endLabel()}
            disabled={rtl() ? startDisabled() : endDisabled()}
            onPress={rtl() ? jumpStart : jumpEnd}
          />
          <View
            role="button"
            accessibilityLabel={isEpub() ? "Open contents" : "Go to page"}
            onPress={() => (isEpub() ? epub().onOpenToc() : r.setGoToOpen(true))}
            style={{
              borderCurve: "continuous",
              transitionProperty: "background-color",
              transitionDuration: motion.press,
              transitionTimingFunction: curves.standard,
            }}
            class="h-7 min-w-[64px] items-center justify-center rounded-full px-2.5 hover:bg-accent active:bg-accent/80"
          >
            <Text class="text-xs font-medium text-popover-foreground" style={{ fontVariant: ["tabular-nums"] }}>
              {pageText()}
            </Text>
          </View>
        </HudPill>
      </View>

      {/* Persistent quiet page footer for text EPUBs while the scrubber is hidden. */}
      <If when={isEpub() && !r.hud.visible("bottom") && preferences().showPageNumber}>
        <View
          testID="reader-page-indicator"
          style={{ position: "absolute", left: 0, right: 0, bottom: 12, alignItems: "center", pointerEvents: "none" }}
        >
          <Text
            class="text-[11px] font-medium"
            style={{ color: backdropInk(), opacity: 0.65, fontVariant: ["tabular-nums"] }}
          >
            {epub().pageLabel()}
          </Text>
        </View>
      </If>

      {/* Display popover: layout / fit for comics, typography for EPUB. */}
      <If when={displayOpen()}>
        <View
          testID="display-popover"
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          onPress={() => r.setDisplayOpen(false)}
        >
          <View
            style={[
              {
                position: "absolute",
                top: 52,
                left: titleBar().left + 10,
                width: 332,
                glassEffect: "regular",
                backdropFilter: "blur(24px)",
              },
              enterMotion({ duration: motion.popover }),
            ]}
            class="rounded-(--radius) border border-border bg-popover/80 shadow-lg"
            onPress={() => {}}
          >
            <Scroll style={{ maxHeight: 620 }} contentStyle={{ padding: 16, gap: 12 }}>
              <Text role="header" accessibilityLevel={2} class="text-xs font-semibold text-popover-foreground">
                {isEpub() ? "Typography & Theme" : "Display"}
              </Text>
              {isEpub() ? <EpubDisplayControls /> : <ComicDisplayControls scope="book" />}
            </Scroll>
          </View>
        </View>
      </If>
    </View>
  );
}
