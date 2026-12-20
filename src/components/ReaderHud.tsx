import { signal, Text, View } from "nsh";
import { Menu, windowState } from "nsh/desktop";
import type { FitMode, LayoutMode } from "kmviewer-native";
import { useReader } from "../reader";
import { spreadLabel } from "../spread";
import { Button, IconButton } from "../ui/Button";
import { Slider } from "../ui/Slider";
import { HudPill } from "../ui/Surface";
import { PageImage } from "./PageImage";

const PREVIEW_W = 96;
const PREVIEW_H = 132;

const LAYOUTS: { id: LayoutMode; icon: "square" | "columns" | "scrollText"; label: string }[] = [
  { id: "single", icon: "square", label: "Single page (1)" },
  { id: "double", icon: "columns", label: "Double page (2)" },
  { id: "continuous", icon: "scrollText", label: "Continuous scroll (3)" },
];

const FITS: { id: FitMode; label: string }[] = [
  { id: "page", label: "Fit Page" },
  { id: "width", label: "Fit Width" },
  { id: "height", label: "Fit Height" },
  { id: "original", label: "Original Size" },
];

/** Floating top and bottom reader controls. */
export function ReaderHud(props: { onClose: () => void; onToggleFullScreen: () => void }) {
  const r = useReader();
  const scrub = signal<number | null>(null);
  const hover = signal<{ pageX: number; trackLeft: number } | null>(null);
  const trackWidth = signal(0);
  const visible = () => r.hud.visible();
  const info = () => r.bookInfo();
  const count = () => info()?.pageCount ?? 0;
  const pageText = () => {
    const s = scrub();
    if (s !== null) return `${s + 1} / ${count()}`;
    if (r.settings().layout === "continuous") return `${r.currentPage() + 1} / ${count()}`;
    return `${spreadLabel(r.currentSpread())} / ${count()}`;
  };
  const atStart = () => {
    const visibleList = r.visiblePages();
    return visibleList.length === 0 || r.currentPage() <= visibleList[0];
  };
  const atEnd = () => {
    const visibleList = r.visiblePages();
    if (visibleList.length === 0) return true;
    const spread = r.currentSpread();
    const last = spread ? spread.pages[spread.pages.length - 1] : r.currentPage();
    return last >= visibleList[visibleList.length - 1];
  };
  const isFullScreen = () => windowState()?.mode === "fullScreen";
  const rtl = () => r.settings().direction === "rtl";

  const openFitMenu = () => {
    const s = r.settings();
    r.hud.hold("menu", true);
    void Menu.popup([
      ...FITS.map((f) => ({
        label: f.label,
        checked: s.fit === f.id,
        onSelect: () => r.updateSettings({ fit: f.id }),
      })),
      { type: "separator" as const },
      {
        label: "Cover Stands Alone",
        checked: s.coverAlone,
        disabled: s.layout !== "double",
        onSelect: () => r.updateSettings({ coverAlone: !r.settings().coverAlone }),
      },
    ]).then(() => r.hud.hold("menu", false));
  };

  const pillHold = (key: string) => ({
    onMouseEnter: () => r.hud.hold(key, true),
    onMouseLeave: () => r.hud.hold(key, false),
  });

  // Maps a page fraction (0 = first page) to a physical track position from
  // the left; in RTL the first page sits at the right end of the scrubber.
  const along = (fraction: number) => (rtl() ? 1 - fraction : fraction);

  // Scrubber preview follows the drag value first, then the hovered track position.
  const preview = () => {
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

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "box-none" }}>
      <If when={preview()}>
        {(p) => (
          <View
            testID="scrubber-preview"
            style={{
              position: "absolute",
              bottom: 64,
              left: Math.round(p().centerX - PREVIEW_W / 2),
              width: PREVIEW_W,
              pointerEvents: "none",
            }}
            class="items-center gap-1 rounded-(--radius) border border-reader-hud-border bg-popover p-1.5 shadow-lg"
          >
            <View style={{ width: PREVIEW_W - 12, height: PREVIEW_H }} class="overflow-hidden rounded-[4px] bg-reader-canvas">
              <PageImage index={p().page} rotation={r.settings().rotation} fade={false} class="size-full" />
            </View>
            <Text class="text-[11px] font-medium text-popover-foreground" style={{ fontVariant: ["tabular-nums"] }}>
              {`${p().page + 1} / ${count()}`}
            </Text>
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
          <View class="min-w-0 shrink px-1 gap-0.5">
            <Text class="line-clamp-1 text-xs font-semibold text-reader-foreground">
              {info()?.title ?? ""}
            </Text>
            <Text class="text-[11px] text-reader-muted" style={{ fontVariant: ["tabular-nums"] }}>
              {pageText()}
            </Text>
          </View>
        </HudPill>

        <View style={{ flex: 1, pointerEvents: "none" }} />

        <HudPill visible={visible()} edge="top" testID="reader-hud-tools" {...pillHold("tools")} class="p-1">
          <IconButton icon="layoutGrid" label="Thumbnail overview (T)" tooltipPlacement="bottom" onPress={r.toggleThumbnails} />
          <IconButton
            icon="search"
            label="Image loupe (U)"
            tooltipPlacement="bottom"
            variant={r.isLoupeActive() ? "hudActive" : "hud"}
            selected={r.isLoupeActive()}
            onPress={r.toggleLoupe}
          />
          <View class="mx-0.5 h-4 w-px bg-reader-hud-border" />
          <Each of={LAYOUTS} key={(l) => l.id}>
            {(layout) => (
              <IconButton
                icon={layout().icon}
                label={layout().label}
                tooltipPlacement="bottom"
                variant={r.settings().layout === layout().id ? "hudActive" : "hud"}
                selected={r.settings().layout === layout().id}
                onPress={() => r.updateSettings({ layout: layout().id })}
              />
            )}
          </Each>
          <View class="mx-0.5 h-4 w-px bg-reader-hud-border" />
          <Button
            label={rtl() ? "RTL" : "LTR"}
            icon={rtl() ? "arrowRightLeft" : "arrowLeftRight"}
            variant="hud"
            size="sm"
            onPress={r.toggleDirection}
          />
          <IconButton icon="fit" label="Fit mode" tooltipPlacement="bottom" onPress={openFitMenu} />
          <IconButton
            icon={isFullScreen() ? "minimize" : "maximize"}
            label={isFullScreen() ? "Exit full screen" : "Enter full screen"}
            tooltipPlacement="bottom"
            onPress={props.onToggleFullScreen}
          />
        </HudPill>
      </View>

      {/* Bottom bar: page scrubber. */}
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
        <HudPill
          visible={visible()}
          edge="bottom"
          {...pillHold("scrubber")}
          class="w-[560px] max-w-full p-1.5"
        >
          {rtl() ? (
            <>
              <IconButton icon="chevronsLeft" label="Last page (End)" disabled={atEnd()} onPress={r.lastPage} />
              <IconButton
                icon="chevronLeft"
                label="Next page"
                disabled={atEnd()}
                onPress={() => r.stepReading(1)}
              />
            </>
          ) : (
            <>
              <IconButton icon="chevronsLeft" label="First page (Home)" disabled={atStart()} onPress={r.firstPage} />
              <IconButton
                icon="chevronLeft"
                label="Previous page"
                disabled={atStart()}
                onPress={() => r.stepReading(-1)}
              />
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
            onMouseLeave={() => hover.set(null)}
          >
            <Slider
              min={0}
              max={Math.max(0, count() - 1)}
              value={scrub() ?? r.currentPage()}
              disabled={count() <= 1}
              accessibilityLabel="Page"
              onChange={(v) => {
                scrub.set(v);
                r.hud.hold("scrub", true);
              }}
              onChangeEnd={(v) => {
                scrub.set(null);
                r.hud.hold("scrub", false);
                r.goToPage(v);
              }}
            />
          </View>
          {rtl() ? (
            <>
              <IconButton
                icon="chevronRight"
                label="Previous page"
                disabled={atStart()}
                onPress={() => r.stepReading(-1)}
              />
              <IconButton icon="chevronsRight" label="First page (Home)" disabled={atStart()} onPress={r.firstPage} />
            </>
          ) : (
            <>
              <IconButton icon="chevronRight" label="Next page" disabled={atEnd()} onPress={() => r.stepReading(1)} />
              <IconButton icon="chevronsRight" label="Last page (End)" disabled={atEnd()} onPress={r.lastPage} />
            </>
          )}
          <Button
            label={pageText()}
            variant="hud"
            size="sm"
            class="min-w-[64px]"
            onPress={() => r.setGoToOpen(true)}
          />
        </HudPill>
      </View>
    </View>
  );
}
