import { signal, Text, View } from "nsh";
import { Menu, titleBar, windowState } from "nsh/desktop";
import type { FitMode, LayoutMode } from "kmviewer-native";
import { spreadLabel } from "../spread";
import { Button, IconButton } from "../ui/Button";
import { Slider } from "../ui/Slider";
import { HudPill } from "../ui/Surface";
import { PageImage } from "./PageImage";
import {
  bookInfo,
  currentPage,
  currentSpread,
  firstPage,
  goToPage,
  hudVisible,
  isHudPinned,
  isLoupeActive,
  lastPage,
  setGoToOpen,
  setHudPinned,
  settings,
  stepReading,
  toggleDirection,
  toggleLoupe,
  toggleThumbnails,
  updateSettings,
  visiblePages,
} from "../store";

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
  const scrub = signal<number | null>(null);
  const hover = signal<{ pageX: number; trackLeft: number } | null>(null);
  const trackWidth = signal(0);
  const visible = () => hudVisible();
  const info = () => bookInfo();
  const count = () => info()?.pageCount ?? 0;
  const pageText = () => {
    const s = scrub();
    if (s !== null) return `${s + 1} / ${count()}`;
    if (settings().layout === "continuous") return `${currentPage() + 1} / ${count()}`;
    return `${spreadLabel(currentSpread())} / ${count()}`;
  };
  const atStart = () => {
    const visibleList = visiblePages();
    return visibleList.length === 0 || currentPage() <= visibleList[0];
  };
  const atEnd = () => {
    const visibleList = visiblePages();
    if (visibleList.length === 0) return true;
    const spread = currentSpread();
    const last = spread ? spread.pages[spread.pages.length - 1] : currentPage();
    return last >= visibleList[visibleList.length - 1];
  };
  const isFullScreen = () => windowState()?.mode === "fullScreen";
  const rtl = () => settings().direction === "rtl";

  const openFitMenu = () => {
    const s = settings();
    setHudPinned(true);
    void Menu.popup([
      ...FITS.map((f) => ({
        label: f.label,
        checked: s.fit === f.id,
        onSelect: () => updateSettings({ fit: f.id }),
      })),
      { type: "separator" as const },
      {
        label: "Cover Stands Alone",
        checked: s.coverAlone,
        disabled: s.layout !== "double",
        onSelect: () => updateSettings({ coverAlone: !settings().coverAlone }),
      },
    ]).then(() => setHudPinned(false));
  };

  const keepOpen = () => setHudPinned(true);
  const release = () => setHudPinned(false);

  // Scrubber preview follows the drag value first, then the hovered track position.
  const preview = () => {
    const total = count();
    const h = hover();
    const width = trackWidth();
    if (total <= 1 || !h || width <= 0) return null;
    const inset = 7;
    const usable = Math.max(1, width - inset * 2);
    const drag = scrub();
    const fraction =
      drag !== null
        ? drag / (total - 1)
        : Math.min(1, Math.max(0, (h.pageX - h.trackLeft - inset) / usable));
    const page = drag !== null ? drag : Math.round(fraction * (total - 1));
    const centerX = h.trackLeft + inset + fraction * usable;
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
              <PageImage index={p().page} rotation={settings().rotation} fade={false} class="size-full" />
            </View>
            <Text class="text-[11px] font-medium text-popover-foreground" style={{ fontVariant: ["tabular-nums"] }}>
              {`${p().page + 1} / ${count()}`}
            </Text>
          </View>
        )}
      </If>
      {/* Top bar: leaves room for the window controls and drags the window. */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          paddingTop: Math.max(titleBar().height, 8) + 4,
          paddingLeft: Math.max(titleBar().left, 8) + 8,
          paddingRight: Math.max(titleBar().right, 8) + 8,
          paddingBottom: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          pointerEvents: "box-none",
        }}
      >
        <HudPill visible={visible()} edge="top" onMouseEnter={keepOpen} onMouseLeave={release} class="max-w-[55%]">
          <IconButton icon="x" label="Close book (Esc)" onPress={props.onClose} />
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

        <HudPill visible={visible()} edge="top" onMouseEnter={keepOpen} onMouseLeave={release}>
          <IconButton icon="layoutGrid" label="Thumbnail overview (T)" onPress={toggleThumbnails} />
          <IconButton
            icon="search"
            label="Image loupe (U)"
            variant={isLoupeActive() ? "hudActive" : "hud"}
            selected={isLoupeActive()}
            onPress={toggleLoupe}
          />
          <View class="mx-0.5 h-4 w-px bg-reader-hud-border" />
          <Each of={LAYOUTS} key={(l) => l.id}>
            {(layout) => (
              <IconButton
                icon={layout().icon}
                label={layout().label}
                variant={settings().layout === layout().id ? "hudActive" : "hud"}
                selected={settings().layout === layout().id}
                onPress={() => updateSettings({ layout: layout().id })}
              />
            )}
          </Each>
          <View class="mx-0.5 h-4 w-px bg-reader-hud-border" />
          <Button
            label={rtl() ? "RTL" : "LTR"}
            icon={rtl() ? "arrowRightLeft" : "arrowLeftRight"}
            variant="hud"
            size="sm"
            onPress={toggleDirection}
          />
          <IconButton icon="fit" label="Fit mode" onPress={openFitMenu} />
          <IconButton
            icon={isFullScreen() ? "minimize" : "maximize"}
            label={isFullScreen() ? "Exit full screen" : "Enter full screen"}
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
          visible={visible() || isHudPinned()}
          edge="bottom"
          onMouseEnter={keepOpen}
          onMouseLeave={release}
          class="w-[560px] max-w-full px-3 py-1.5 gap-1"
        >
          <IconButton icon="chevronsLeft" label="First page (Home)" disabled={atStart()} onPress={firstPage} />
          <IconButton
            icon="chevronLeft"
            label="Previous page"
            disabled={atStart()}
            onPress={() => stepReading(-1)}
          />
          <View
            class="flex-1 mx-1"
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
              value={scrub() ?? currentPage()}
              disabled={count() <= 1}
              accessibilityLabel="Page"
              onChange={(v) => scrub.set(v)}
              onChangeEnd={(v) => {
                scrub.set(null);
                goToPage(v);
              }}
            />
          </View>
          <IconButton icon="chevronRight" label="Next page" disabled={atEnd()} onPress={() => stepReading(1)} />
          <IconButton icon="chevronsRight" label="Last page (End)" disabled={atEnd()} onPress={lastPage} />
          <Button
            label={pageText()}
            variant="hud"
            size="sm"
            class="min-w-[64px]"
            onPress={() => setGoToOpen(true)}
          />
        </HudPill>
      </View>
    </View>
  );
}
