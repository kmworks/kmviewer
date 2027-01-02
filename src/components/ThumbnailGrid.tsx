import { computed, effect, keymap, linkedSignal, Scroll, type ScrollRef, signal, Text, token, untracked, View } from "nsh";
import { titleBar } from "nsh/desktop";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { ContextActionMenu, type MenuEntry } from "../ui/Menu";
import { enterMotion } from "../ui/Motion";
import { curves, motion, sizes } from "../ui/tokens";
import { useWindowDraggable } from "../ui/WindowDragStrip";
import { PageImage } from "./PageImage";

const CELL_W = 112;
const THUMB_H = 152;
const CELL_H = THUMB_H + 26;
const GAP = 12;
const PAD = 20;
const HEADER_H = 48;
const OVERSCAN_ROWS = 2;

/** Full-window thumbnail overview (Thumbnail Exposé) with windowed rows so
 * long books only decode the pages on screen. */
export function ThumbnailGrid() {
  const r = useReader();
  const draggable = useWindowDraggable();
  let scrollRef: ScrollRef | undefined;
  const viewport = signal({ width: 0, height: 0 });
  const scrollY = signal(0);
  // Starts on the current page each time the overview opens; arrow keys then move it.
  const selected = linkedSignal(() => (r.isThumbnailsOpen() ? r.currentPage() : 0));
  let needsInitialScroll = true;

  const count = () => r.bookInfo()?.pageCount ?? 0;
  const cols = () => Math.max(1, Math.floor((viewport().width - PAD * 2 + GAP) / (CELL_W + GAP)));
  const rowCount = () => Math.ceil(count() / cols());
  const rowH = CELL_H + GAP;

  const range = computed(() => {
    const rows = rowCount();
    const c = cols();
    const h = viewport().height;
    const y = scrollY();
    if (rows === 0 || h <= 0) return { first: 0, last: -1 };
    const first = Math.max(0, Math.floor(y / rowH) - OVERSCAN_ROWS);
    const last = Math.min(rows - 1, Math.ceil((y + h) / rowH) + OVERSCAN_ROWS);
    return { first: first * c, last: Math.min(count() - 1, (last + 1) * c - 1) };
  });

  const indices = computed(() => {
    const { first, last } = range();
    const out: number[] = [];
    for (let i = first; i <= last; i++) out.push(i);
    return out;
  });

  const openPage = (index: number) => {
    r.setThumbnailsOpen(false);
    r.goToPage(index);
  };

  const scrollToPage = (index: number) => {
    const c = untracked(cols);
    const row = Math.floor(index / c);
    scrollRef?.scrollTo({ y: Math.max(0, row * rowH - CELL_H), animated: false });
  };

  effect(() => {
    if (!r.isThumbnailsOpen() || r.isShortcutsOpen()) return;
    const move = (delta: number) => {
      const next = Math.max(0, Math.min(count() - 1, selected() + delta));
      selected.set(next);
      scrollToPage(next);
    };
    keymap.bind(
      {
        left: () => move(-1),
        right: () => move(1),
        up: () => move(-cols()),
        down: () => move(cols()),
        home: () => move(-count()),
        end: () => move(count()),
        enter: () => openPage(selected()),
        space: () => openPage(selected()),
        escape: () => r.setThumbnailsOpen(false),
      },
      { when: "notEditing", overFocused: "pointer" },
    );
  });

  const cellMenu = (index: number): MenuEntry[] => {
    const hidden = r.hiddenPageSet().has(index);
    return [
      { label: "Go to Page", icon: "hash", onSelect: () => openPage(index) },
      { type: "separator" },
      {
        label: "Export Page…",
        icon: "download",
        onSelect: () => {
          r.setThumbnailsOpen(false);
          void r.exportPage(index);
        },
      },
      { label: "Copy Page Image", icon: "copy", onSelect: () => void r.copyPageImage(index) },
      { type: "separator" },
      hidden
        ? { label: "Unhide Page", icon: "eye", onSelect: () => r.unhidePage(index) }
        : {
            label: "Hide Page",
            icon: "eyeOff",
            disabled: count() - r.hiddenPageSet().size <= 1,
            onSelect: () => r.hidePages([index]),
          },
    ];
  };

  const gridWidth = () => {
    const c = cols();
    return c * CELL_W + (c - 1) * GAP;
  };

  return (
    <View
      testID="thumbnail-overview"
      accessibilityLabel="Thumbnail overview"
      style={[
        {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backdropFilter: "blur(24px)",
        },
        enterMotion(),
      ]}
      class="bg-background/95"
      onLayout={(e) =>
        viewport.set({
          width: e.bounds.size.width,
          height: Math.max(0, e.bounds.size.height - Math.max(HEADER_H, titleBar().height)),
        })
      }
    >
      <View
        testID="thumbnail-header"
        desktop={{ windowDrag: draggable() }}
        style={{
          height: Math.max(HEADER_H, titleBar().height),
          paddingLeft: Math.max(16, titleBar().left + 12),
          paddingRight: Math.max(16, titleBar().right + 16),
        }}
        class="flex-row items-center justify-between border-b border-border"
      >
        <View class="flex-row items-center gap-2">
          <View class="flex-row items-center gap-1.5">
            <Icon name="layoutGrid" size={sizes.iconSm} tint={token("foreground")} />
            <Text role="header" class="text-sm font-semibold text-foreground">
              Pages
            </Text>
          </View>
          <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {r.hiddenPageSet().size > 0
              ? `${count()} pages · ${r.hiddenPageSet().size} hidden`
              : `${count()} pages`}
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <If when={r.hiddenPageSet().size > 0}>
            <Button label="Unhide All" icon="eye" variant="secondary" size="sm" onPress={r.unhideAllPages} />
          </If>
          <Button label="Done" variant="primary" size="sm" onPress={() => r.setThumbnailsOpen(false)} />
        </View>
      </View>

      <Scroll
        ref={(r) => {
          scrollRef = r;
          needsInitialScroll = true;
        }}
        class="flex-1"
        scrollEventThrottle={32}
        onLayout={() => {
          if (!needsInitialScroll) return;
          needsInitialScroll = false;
          scrollToPage(untracked(selected));
        }}
        onScroll={(e) => scrollY.set(e.offset.y)}
      >
        <View style={{ height: PAD }} />
        <View
          style={{
            width: gridWidth(),
            marginLeft: Math.max(PAD, (viewport().width - gridWidth()) / 2),
            height: Math.max(0, Math.floor(range().first / cols()) * rowH),
          }}
        />
        <View
          style={{
            width: gridWidth(),
            marginLeft: Math.max(PAD, (viewport().width - gridWidth()) / 2),
            gap: GAP,
          }}
          class="flex-row flex-wrap"
        >
          <Each of={indices()} key={(i) => i}>
            {(index) => (
              <ThumbCell
                index={index()}
                current={
                  r.settings().layout === "double"
                    ? (r.currentSpread()?.pages.includes(index()) ?? false)
                    : r.currentPage() === index()
                }
                selected={selected() === index()}
                hidden={r.hiddenPageSet().has(index())}
                rotation={r.settings().rotation}
                onOpen={() => openPage(index())}
                menuItems={() => cellMenu(index())}
              />
            )}
          </Each>
        </View>
        <View
          style={{
            height:
              Math.max(0, (rowCount() - Math.ceil((range().last + 1) / cols())) * rowH) + PAD,
          }}
        />
      </Scroll>
    </View>
  );
}

function ThumbCell(props: {
  index: number;
  current: boolean;
  selected: boolean;
  hidden: boolean;
  rotation: number;
  onOpen: () => void;
  menuItems: () => readonly MenuEntry[];
}) {
  const highlight = () => props.current || props.selected;
  return (
    <ContextActionMenu
      class="self-start"
      items={props.menuItems}
      trigger={
        <View
          role="button"
          accessibilityLabel={`Page ${props.index + 1}${props.hidden ? ", hidden" : ""}${props.current ? ", current" : ""}`}
          accessibilityState={{ selected: props.current }}
          onPress={props.onOpen}
          style={{ width: CELL_W, height: CELL_H }}
          class="items-center gap-1.5"
        >
          <View
            style={{
              width: CELL_W,
              height: THUMB_H,
              transitionProperty: "border-color",
              transitionDuration: 140,
              transitionTimingFunction: curves.out,
            }}
            class={`items-center justify-center overflow-hidden rounded-[6px] border-2 bg-reader-canvas ${
              highlight() ? "border-primary" : "border-border hover:border-muted-foreground"
            }`}
          >
            <View
              class="size-full items-center justify-center"
              style={{
                opacity: props.hidden ? 0.3 : 1,
                transitionProperty: "opacity",
                transitionDuration: motion.toast,
                transitionTimingFunction: curves.standard,
              }}
            >
              <PageImage index={props.index} rotation={props.rotation} fade={false} class="size-full" />
            </View>
            <If when={props.hidden}>
              <View
                style={{ position: "absolute", top: 6, right: 6 }}
                class="size-6 items-center justify-center rounded-full bg-reader-hud/90"
              >
                <Icon name="eyeOff" size={13} tint={token("reader-foreground")} />
              </View>
            </If>
          </View>
          <Text
            class={`text-[11px] ${props.current ? "font-semibold text-primary" : "text-muted-foreground"}`}
            style={{ fontVariant: ["tabular-nums"], transitionDuration: motion.preview }}
          >
            {props.index + 1}
          </Text>
        </View>
      }
    />
  );
}
