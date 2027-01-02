import { effect, keymap, Scroll, signal, Text, token, untracked, View } from "nsh";
import { titleBar } from "nsh/desktop";
import type { EpubBookmark } from "kmviewer-native";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/Button";
import { enterMotion } from "../ui/Motion";
import { SegmentedControl } from "../ui/SegmentedControl";
import { curves, motion, sizes } from "../ui/tokens";
import { WindowDragStrip } from "../ui/WindowDragStrip";
import { ThumbnailGrid } from "./ThumbnailGrid";

type Tab = "contents" | "bookmarks" | "pages";

/** Overlay with the document outline (EPUB contents or PDF bookmarks),
 * EPUB reading bookmarks and page thumbnails. */
export function EpubContentsSheet() {
  const r = useReader();
  const tab = signal<Tab>("contents");
  const selected = signal(0);
  const isEpub = () => r.isEpub();
  const toc = () => r.epubToc();
  const bookmarks = () => r.epubBookmarks();

  const jump = (page: number) => {
    if (page < 0) return;
    r.setThumbnailsOpen(false);
    r.goToPage(page);
  };

  effect(() => {
    if (!r.isThumbnailsOpen()) return;
    r.refreshEpubBookmarks();
    if (!r.isEpub()) r.refreshOutline();
  });

  effect(() => {
    if (!r.isThumbnailsOpen() || r.isShortcutsOpen() || tab() === "pages") return;
    const count = () => (untracked(tab) === "contents" ? untracked(toc).length : untracked(bookmarks).length);
    const move = (delta: number) => {
      const n = count();
      if (n === 0) return;
      selected.set(Math.max(0, Math.min(n - 1, untracked(selected) + delta)));
    };
    const open = () => {
      const i = untracked(selected);
      if (untracked(tab) === "contents") {
        const item = untracked(toc)[i];
        if (item) jump(item.chapter);
      } else {
        const bm: EpubBookmark | undefined = untracked(bookmarks)[i];
        if (bm) jump(bm.position);
      }
    };
    keymap.bind(
      {
        up: () => move(-1),
        down: () => move(1),
        left: () => tab.set("contents"),
        right: () => tab.set("bookmarks"),
        enter: open,
        space: open,
        escape: () => r.setThumbnailsOpen(false),
      },
      { when: "notEditing", overFocused: "pointer" },
    );
  });

  const tabs = () => [
    { value: "contents" as const, label: "Contents", icon: "list" as const },
    {
      value: "bookmarks" as const,
      label: `Bookmarks${bookmarks().length ? ` (${bookmarks().length})` : ""}`,
      icon: "bookmark" as const,
    },
    { value: "pages" as const, label: "Pages", icon: "layoutGrid" as const },
  ];
  const switchTab = (t: Tab) => {
    if (untracked(tab) === t) return;
    selected.set(0);
    tab.set(t);
  };
  const currentPage = () => r.currentPage();
  // Index of the TOC entry containing the current page (last entry at or before it).
  const activeIndex = () => {
    const page = currentPage();
    let best = -1;
    toc().forEach((item, i) => {
      if (item.chapter >= 0 && item.chapter <= page) best = i;
    });
    return best;
  };

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "box-none" }}>
      {tab() === "pages" ? (
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
          <ThumbnailGrid />
          <View style={{ position: "absolute", top: 10, left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" }}>
            <SegmentedControl accessibilityLabel="Contents view" value={tab()} options={tabs()} onChange={switchTab} />
          </View>
        </View>
      ) : (
    <View
      testID="epub-contents"
      accessibilityLabel="Contents and bookmarks"
      style={[
        {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backdropFilter: "blur(24px)",
          paddingTop: Math.max(20, titleBar().height),
          paddingBottom: 20,
          paddingLeft: Math.max(24, titleBar().left + 12),
          paddingRight: Math.max(24, titleBar().right + 12),
        },
        enterMotion(),
      ]}
      class="items-center bg-background/95"
    >
      <View class="w-full max-w-[640px] flex-1 gap-4">
        <View class="flex-row items-center justify-between gap-3">
          <SegmentedControl accessibilityLabel="Contents view" value={tab()} options={tabs()} onChange={switchTab} />
          <View class="flex-row items-center gap-2">
            <Button
              label={r.isCurrentPageBookmarked() ? "Remove Bookmark" : "Add Bookmark"}
              icon="bookmark"
              iconFilled={r.isCurrentPageBookmarked()}
              variant="secondary"
              size="sm"
              onPress={r.toggleBookmark}
            />
            <Button label="Done" variant="primary" size="sm" onPress={() => r.setThumbnailsOpen(false)} />
          </View>
        </View>

        {tab() === "contents" ? (
          <Scroll class="flex-1" contentStyle={{ gap: 2, paddingBottom: 16 }}>
            <If when={toc().length === 0}>
              <Text class="py-8 text-center text-xs text-muted-foreground">
                {isEpub() ? "This book has no table of contents." : "This PDF has no outline."}
              </Text>
            </If>
            <Each of={toc()} key={(item) => `${item.chapter}:${item.depth}:${item.label}`}>
              {(item, i) => {
                const active = () => activeIndex() === i();
                const focused = () => selected() === i();
                return (
                  <View
                    role="button"
                    accessibilityLabel={item().label}
                    onPress={() => jump(item().chapter)}
                    style={{
                      paddingLeft: 12 + item().depth * 18,
                      transitionProperty: "background-color",
                      transitionDuration: motion.press,
                      transitionTimingFunction: curves.standard,
                    }}
                    class={`flex-row items-center justify-between rounded-(--radius) py-2 pr-3 ${
                      active() ? "bg-accent" : focused() ? "bg-accent/60" : "hover:bg-accent/50"
                    }`}
                  >
                    <Text class={`flex-1 text-xs ${item().depth === 0 ? "font-semibold" : ""} text-foreground`}>
                      {item().label}
                    </Text>
                    <Text class="text-[11px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                      {item().chapter >= 0 ? `${item().chapter + 1}` : ""}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </Scroll>
        ) : (
          <Scroll class="flex-1" contentStyle={{ gap: 2, paddingBottom: 16 }}>
            <If when={bookmarks().length === 0}>
              <Text class="py-8 text-center text-xs text-muted-foreground">
                No bookmarks yet. Use Add Bookmark to save your place.
              </Text>
            </If>
            <Each of={bookmarks()} key={(bm) => bm.id}>
              {(bm) => (
                <View
                  class="flex-row items-center gap-2 rounded-(--radius) px-3 py-2 hover:bg-accent/50"
                  style={{
                    transitionProperty: "background-color",
                    transitionDuration: motion.press,
                    transitionTimingFunction: curves.standard,
                  }}
                >
                  <Icon name="bookmark" size={sizes.iconSm} tint={token("primary")} filled />
                  <View
                    role="button"
                    accessibilityLabel={`Go to ${bm().label}`}
                    onPress={() => jump(bm().position)}
                    class="flex-1 flex-row items-center justify-between"
                  >
                    <Text class="text-xs text-foreground">{bm().label}</Text>
                    <Text class="text-[11px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                      {`Page ${bm().position + 1}`}
                    </Text>
                  </View>
                  <IconButton icon="trash" label={`Remove ${bm().label}`} variant="ghost" onPress={() => r.removeEpubBookmark(bm().id)} class="size-6" />
                </View>
              )}
            </Each>
          </Scroll>
        )}
      </View>
      <WindowDragStrip />
    </View>
      )}
    </View>
  );
}
