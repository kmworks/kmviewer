import { Scroll, signal, Text, View } from "nsh";
import { windowState } from "nsh/desktop";
import { Comic } from "kmviewer-native";
import { useReader } from "../reader";
import { spreadLabel } from "../spread";
import { preferences, setSettingsOpen } from "../store";
import { IconButton } from "../ui/Button";
import { ActionMenu, type MenuEntry } from "../ui/Menu";
import { animatePresence, enterMotion } from "../ui/Motion";
import { Slider } from "../ui/Slider";
import { HudPill } from "../ui/Surface";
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
  onAddBookmark: () => void;
}

/** Floating top and bottom reader controls shared by the image and EPUB readers. */
export function ReaderHud(props: { onClose: () => void; onToggleFullScreen: () => void; epub?: EpubHudController }) {
  const r = useReader();
  const scrub = signal<number | null>(null);
  const hover = signal<{ pageX: number; trackLeft: number } | null>(null);
  const trackWidth = signal(0);
  const visible = () => r.hud.visible();
  const info = () => r.bookInfo();
  const isEpub = () => props.epub !== undefined;
  const epub = () => props.epub!;
  const count = () => (isEpub() ? epub().totalPositions() : (info()?.pageCount ?? 0));
  const currentValue = () => (isEpub() ? epub().position() : r.currentPage());
  const rtl = () => (isEpub() ? epub().rtl() : r.settings().direction === "rtl");
  const isFullScreen = () => windowState()?.mode === "fullScreen";
  const displayOpen = () => r.isDisplayOpen();

  const pageText = () => {
    const s = scrub();
    if (s !== null) return `${s + 1} / ${count()}`;
    if (isEpub()) return epub().pageLabel();
    if (r.settings().layout === "continuous") return `${r.currentPage() + 1} / ${count()}`;
    return `${spreadLabel(r.currentSpread())} / ${count()}`;
  };
  const subtitle = () => {
    if (!isEpub()) return pageText();
    const chapter = epub().chapterTitle();
    return chapter ? `${chapter} · ${pageText()}` : pageText();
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

  const pillHold = (key: string) => ({
    onMouseEnter: () => r.hud.hold(key, true),
    onMouseLeave: () => r.hud.hold(key, false),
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
        { label: "Add Bookmark", icon: "bookmark", onSelect: epub().onAddBookmark },
        { type: "separator" },
        { label: "Book Info & Notes…", icon: "info", shortcut: "mod+i", onSelect: () => r.setNotesOpen(true) },
        { label: "Show in File Manager", icon: "folderOpen", onSelect: r.revealCurrentBook },
        { type: "separator" },
        { label: "Settings…", icon: "settings", shortcut: "mod+,", onSelect: () => setSettingsOpen(true) },
        { label: "Close Book", icon: "x", onSelect: props.onClose },
      ];
    }
    return [
      ...(r.isPdf()
        ? ([
            { label: "Add Bookmark", icon: "bookmark", onSelect: r.addEpubBookmark },
            { type: "separator" },
          ] satisfies MenuEntry[])
        : []),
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
      { label: "Settings…", icon: "settings", shortcut: "mod+,", onSelect: () => setSettingsOpen(true) },
      { label: "Close Book", icon: "x", onSelect: props.onClose },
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
    r.hud.hold("scrub", false);
    if (isEpub()) epub().onScrub(v);
    else r.goToPage(v);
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
            opacity: visible() ? 1 : 0,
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
            opacity: visible() ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: motion.hud,
            transitionTimingFunction: curves.out,
          }}
        />
      </If>

      <If when={preview()}>
        {(p) => (
          // Outer view glides along the track; inner bubble plays the entrance
          // (its motion owns opacity/transform, so the two never fight).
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
              style={enterMotion("bubble")}
              class="items-center gap-1 rounded-(--radius) border border-reader-hud-border bg-popover p-1.5 shadow-lg"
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

      {/* Top bar: sits inside the content area below the system title bar. */}
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          paddingTop: 12,
          paddingLeft: 16,
          paddingRight: 16,
          paddingBottom: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          pointerEvents: "box-none",
        }}
      >
        <HudPill visible={visible()} edge="top" {...pillHold("title")} class="max-w-[55%] p-1">
          <IconButton icon="x" label="Close book" tooltipPlacement="bottom" onPress={props.onClose} />
          <View class="min-w-0 shrink px-1.5 gap-0.5">
            <Text class="line-clamp-1 text-xs font-semibold text-reader-foreground">{info()?.title ?? ""}</Text>
            <Text class="line-clamp-1 text-[11px] text-reader-muted" style={{ fontVariant: ["tabular-nums"] }}>
              {subtitle()}
            </Text>
          </View>
        </HudPill>

        <View style={{ flex: 1, pointerEvents: "none" }} />

        <HudPill visible={visible()} edge="top" testID="reader-hud-tools" {...pillHold("tools")} class="p-1">
          {isEpub() ? (
            <IconButton icon="search" label="Find in book (⌘F)" tooltipPlacement="bottom" onPress={epub().onOpenFind} />
          ) : (
            <If when={r.ocrEnabled()}>
              <IconButton icon="search" label="Find in book (⌘F)" tooltipPlacement="bottom" onPress={() => r.setFindOpen(true)} />
            </If>
          )}
          {isEpub() ? (
            <IconButton icon="list" label="Contents & bookmarks (T)" tooltipPlacement="bottom" onPress={epub().onOpenToc} />
          ) : r.isPdf() ? (
            <IconButton icon="list" label="Contents (T)" tooltipPlacement="bottom" onPress={r.toggleThumbnails} />
          ) : (
            <IconButton icon="layoutGrid" label="Thumbnail overview (T)" tooltipPlacement="bottom" onPress={r.toggleThumbnails} />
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
          <If when={!isEpub()}>
            <IconButton
              icon="zoomIn"
              label="Image loupe (U)"
              tooltipPlacement="bottom"
              variant={r.isLoupeActive() ? "hudActive" : "hud"}
              selected={r.isLoupeActive()}
              onPress={r.toggleLoupe}
            />
          </If>
          <View class="mx-0.5 h-4 w-px bg-reader-hud-border" />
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
          <IconButton
            icon={isFullScreen() ? "minimize" : "maximize"}
            label={isFullScreen() ? "Exit full screen" : "Enter full screen"}
            tooltipPlacement="bottom"
            onPress={props.onToggleFullScreen}
          />
        </HudPill>
      </View>

      {/* Bottom bar: scrubber and paging buttons (mirrored in RTL). */}
      <View
        style={{
          position: "absolute",
          left: 16,
          right: 16,
          bottom: 16,
          alignItems: "center",
          pointerEvents: "box-none",
        }}
      >
        <HudPill visible={visible()} edge="bottom" {...pillHold("scrubber")} class="w-[560px] max-w-full p-1.5">
          {rtl() ? (
            <>
              <IconButton icon="chevronsLeft" label={endLabel()} disabled={endDisabled()} onPress={jumpEnd} />
              <IconButton icon="chevronLeft" label="Next page" disabled={atEnd()} onPress={stepNext} />
            </>
          ) : (
            <>
              <IconButton icon="chevronsLeft" label={startLabel()} disabled={startDisabled()} onPress={jumpStart} />
              <IconButton icon="chevronLeft" label="Previous page" disabled={atStart()} onPress={stepPrev} />
            </>
          )}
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
              accessibilityLabel="Page"
              onChange={(v) => {
                scrub.set(v);
                r.hud.hold("scrub", true);
              }}
              onChangeEnd={commitScrub}
            />
          </View>
          {rtl() ? (
            <>
              <IconButton icon="chevronRight" label="Previous page" disabled={atStart()} onPress={stepPrev} />
              <IconButton icon="chevronsRight" label={startLabel()} disabled={startDisabled()} onPress={jumpStart} />
            </>
          ) : (
            <>
              <IconButton icon="chevronRight" label="Next page" disabled={atEnd()} onPress={stepNext} />
              <IconButton icon="chevronsRight" label={endLabel()} disabled={endDisabled()} onPress={jumpEnd} />
            </>
          )}
          <View
            role="button"
            accessibilityLabel={isEpub() ? "Open contents" : "Go to page"}
            onPress={() => (isEpub() ? epub().onOpenToc() : r.setGoToOpen(true))}
            style={{
              borderCurve: "continuous",
              transitionProperty: "background-color, transform",
              transitionDuration: motion.press,
              transitionTimingFunction: curves.standard,
            }}
            class="h-7 min-w-[68px] items-center justify-center rounded-full px-2.5 hover:bg-reader-hud-hover active:scale-95 active:bg-reader-hud-active"
          >
            <Text class="text-xs font-medium text-reader-foreground" style={{ fontVariant: ["tabular-nums"] }}>
              {pageText()}
            </Text>
          </View>
        </HudPill>
      </View>

      {/* Display popover: layout / fit for comics, typography for EPUB. */}
      <If when={displayOpen()}>
        <View
          testID="display-popover"
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          onPress={() => r.setDisplayOpen(false)}
        >
          <View
            style={[
              { position: "absolute", top: 56, right: 16, width: 332, transformOrigin: "100% 0%" },
              enterMotion("popover"),
            ]}
            class="rounded-(--radius) border border-border bg-popover shadow-lg"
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
