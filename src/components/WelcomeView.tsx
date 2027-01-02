import { effect, Image, keymap, platform, Scroll, signal, Text, token, untracked, View } from "nsh";
import { currentWindow, titleBar } from "nsh/desktop";
import { Comic, type RecentBook } from "kmviewer-native";
import { useReader } from "../reader";
import {
  isSettingsOpenFor,
  openNewWindow,
  pickAndOpenFile,
  pickAndOpenFolder,
  recentBooks,
  removeRecent,
  setSettingsOpen,
} from "../store";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { ContextActionMenu, type MenuEntry, shortcutHint } from "../ui/Menu";
import { enterMotion } from "../ui/Motion";
import { HudGlassButton } from "../ui/Surface";
import { curves, motion, sizes } from "../ui/tokens";
import { WindowDragStrip } from "../ui/WindowDragStrip";
import { OpenProgress } from "./OpenProgress";

const FORMATS = ["CBZ", "CBR", "CB7", "CBT", "ZIP", "RAR", "7Z", "TAR", "LHA", "PDF", "EPUB", "Folders"];
const CARD_STEP = 124 + 16;

/** Placeholder screen shown when a window has no open book: drop zone,
 * file/folder pickers, recent books and a top-right Settings button. Clears
 * the hidden title bar's window controls, stays fully keyboard-operable, and
 * closes its window on Escape. */
export function WelcomeView(props: { windowId: string }) {
  const r = useReader();
  const win = currentWindow();
  const recents = () => recentBooks();
  const selected = signal(0);
  const listWidth = signal(0);
  const cols = () => Math.max(1, Math.floor((listWidth() + 16) / CARD_STEP));
  const selectedIndex = () => Math.min(selected(), Math.max(0, recents().length - 1));

  effect(() => {
    const idle = () =>
      !untracked(r.isLoading) && !untracked(r.passwordPrompt) && !isSettingsOpenFor(props.windowId);
    const move = (delta: number) => {
      if (!idle()) return;
      const count = untracked(recents).length;
      if (count === 0) return;
      selected.set(Math.max(0, Math.min(count - 1, untracked(selectedIndex) + delta)));
    };
    const openSelected = () => {
      if (!idle()) return;
      const list = untracked(recents);
      const book = list[untracked(selectedIndex)];
      if (book) void r.openBook(book.path);
      else void pickAndOpenFile();
    };
    keymap.bind(
      {
        o: () => {
          if (idle()) void pickAndOpenFile();
        },
        "shift+o": () => {
          if (idle()) void pickAndOpenFolder();
        },
        "mod+,": () => {
          if (idle()) setSettingsOpen(true);
        },
        h: () => {
          if (idle()) r.toggleShortcuts();
        },
        "shift+/": () => {
          if (idle()) r.toggleShortcuts();
        },
        left: () => move(-1),
        right: () => move(1),
        up: () => move(-cols()),
        down: () => move(cols()),
        home: () => {
          if (idle()) selected.set(0);
        },
        end: () => {
          if (idle()) selected.set(Math.max(0, untracked(recents).length - 1));
        },
        enter: openSelected,
        space: openSelected,
        escape: () => {
          if (!idle() || untracked(r.isShortcutsOpen)) return;
          win.close();
        },
      },
      { when: "notEditing", overFocused: "pointer" },
    );
  });

  const errorEnter = enterMotion({ duration: motion.toast });

  return (
    <View testID="welcome-root" class="flex-1 bg-background">
      <Scroll
        class="flex-1"
        contentStyle={{
          flexGrow: 1,
          justifyContent: "center",
          padding: 32,
          paddingTop: 32 + titleBar().height,
          gap: 32,
          alignItems: "center",
        }}
      >
        <View class="w-full max-w-[760px] gap-8">
          <If when={r.loadError()}>
            <View
              role="alert"
              style={errorEnter}
              class="flex-row items-center gap-3 rounded-(--radius) border border-destructive bg-card px-4 py-3"
            >
              <Text class="flex-1 text-xs text-destructive">{r.loadError()}</Text>
              <Button label="Dismiss" variant="ghost" size="sm" onPress={r.clearError} />
            </View>
          </If>

          <View
            class={`items-center justify-center gap-4 rounded-[16px] border-2 border-dashed px-8 py-14 ${
              r.isDragOver() ? "border-primary bg-primary/10" : "border-border bg-card"
            }`}
            style={{
              transitionProperty: "border-color, background-color",
              transitionDuration: 160,
              transitionTimingFunction: curves.out,
            }}
          >
            <View class="size-14 items-center justify-center rounded-full bg-primary/10">
              <Icon name="bookOpen" size={28} tint={token("primary")} />
            </View>
            <View class="items-center gap-1.5">
              <Text role="header" class="text-lg font-semibold text-foreground">
                {r.isLoading() ? "Opening comic…" : "Open a comic to start reading"}
              </Text>
              <Text class="text-center text-sm text-muted-foreground">
                Drop a comic archive or an image folder anywhere in this window.
              </Text>
            </View>
            <View class="flex-row flex-wrap items-center justify-center gap-2.5 pt-1">
              <Button
                label={r.isLoading() ? "Opening…" : "Open File…"}
                icon="bookOpen"
                variant="primary"
                disabled={r.isLoading()}
                onPress={() => void pickAndOpenFile()}
              />
              <Button
                label="Open Folder…"
                icon="folderOpen"
                variant="secondary"
                disabled={r.isLoading()}
                onPress={() => void pickAndOpenFolder()}
              />
            </View>
            <If when={r.isLoading()}>
              <OpenProgress testID="welcome-open-progress" class="items-center pt-1" />
            </If>
            <View class="flex-row flex-wrap items-center justify-center gap-1.5 pt-2">
              <Each of={FORMATS} key={(f) => f}>
                {(format) => (
                  <View class="rounded-full bg-muted px-2.5 py-0.5">
                    <Text class="text-[11px] font-medium text-muted-foreground">{format()}</Text>
                  </View>
                )}
              </Each>
            </View>
          </View>

          <If when={recents().length > 0}>
            <View class="gap-3">
              <View class="flex-row items-baseline justify-between gap-4">
                <View class="flex-row items-center gap-1.5">
                  <Icon name="history" size={sizes.iconSm} tint={token("foreground")} />
                  <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">
                    Recent
                  </Text>
                </View>
                <Text class="shrink text-right text-[11px] text-muted-foreground">
                  {`${recents().length} ${recents().length === 1 ? "book" : "books"} · ← → select · Return open · O open file`}
                </Text>
              </View>
              <View
                class="flex-row flex-wrap gap-4"
                onLayout={(e) => listWidth.set(e.bounds.size.width)}
              >
                <Each of={recents()} key={(book) => book.path}>
                  {(book, i) => (
                    <RecentCard
                      book={book()}
                      selected={selectedIndex() === i()}
                      onOpen={() => void r.openBook(book().path)}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>
        </View>
      </Scroll>
      <WindowDragStrip />

      {/* Above the drag strip, on the reader HUD's 10pt inset and clear of
          the system caption buttons on Windows and Linux. */}
      <View
        style={{
          position: "absolute",
          top: 10,
          right: titleBar().right + 10,
          pointerEvents: "box-none",
        }}
      >
        <HudGlassButton testID="welcome-settings" visible={true} class="size-9 p-1">
          <IconButton
            icon="settings"
            label={`Settings (${shortcutHint("mod+,")})`}
            tooltipPlacement="bottom"
            onPress={() => setSettingsOpen(true)}
          />
        </HudGlassButton>
      </View>
    </View>
  );
}

function RecentCard(props: { book: RecentBook; selected: boolean; onOpen: () => void }) {
  const r = useReader();
  const progress = () =>
    props.book.pageCount > 0 ? Math.min(1, (props.book.lastPage + 1) / props.book.pageCount) : 0;
  const subtitle = () => `Page ${props.book.lastPage + 1} of ${props.book.pageCount}`;
  const menuItems = (): MenuEntry[] => [
    { label: "Open", icon: "bookOpen", onSelect: props.onOpen },
    { label: "Open in New Window", icon: "appWindow", onSelect: () => openNewWindow(props.book.path) },
    ...(platform.desktop
      ? [
          {
            label: "Show in File Manager",
            icon: "folderOpen",
            onSelect: () =>
              void Comic.revealPath(props.book.path).catch((e) =>
                r.showNotice(e instanceof Error ? e.message : String(e)),
              ),
          } satisfies MenuEntry,
        ]
      : []),
    { type: "separator" },
    { label: "Remove from Recent", icon: "trash", onSelect: () => void removeRecent(props.book.path) },
  ];

  return (
    <ContextActionMenu
      class="self-start"
      items={menuItems}
      trigger={
        <View
          role="button"
          accessibilityLabel={`${props.book.title}, ${subtitle()}`}
          accessibilityState={{ selected: props.selected }}
          onPress={props.onOpen}
          class={`w-[124px] gap-2 rounded-(--radius) border-2 p-1.5 hover:bg-accent active:opacity-80 ${
            props.selected ? "border-primary bg-accent" : "border-transparent"
          }`}
          style={{
            transitionProperty: "background-color, border-color, opacity",
            transitionDuration: 140,
            transitionTimingFunction: curves.out,
          }}
        >
          <View class="h-[168px] w-full items-center justify-center overflow-hidden rounded-[6px] border border-border bg-muted">
            {props.book.coverPath ? (
              <Image
                src={props.book.coverPath}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            ) : (
              <Icon name="bookOpen" size={sizes.iconLg} tint={token("muted-foreground")} />
            )}
          </View>
          <View class="gap-1 px-0.5">
            <Text class="line-clamp-2 text-xs font-medium text-foreground">
              {props.book.title}
            </Text>
            <Text class="text-[11px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
              {subtitle()}
            </Text>
            <View class="h-1 w-full overflow-hidden rounded-full bg-muted">
              <View class="h-full rounded-full bg-primary" style={{ width: `${Math.round(progress() * 100)}%` }} />
            </View>
          </View>
        </View>
      }
    />
  );
}
