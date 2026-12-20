import { Image, platform, Scroll, Text, token, View } from "nsh";
import { Menu, revealPath, titleBar } from "nsh/desktop";
import type { RecentBook } from "kmviewer-native";
import { useReader } from "../reader";
import { openNewWindow, pickAndOpenFile, pickAndOpenFolder, recentBooks, removeRecent } from "../store";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { sizes } from "../ui/tokens";

const FORMATS = ["CBZ", "CBR", "CB7", "CBT", "ZIP", "RAR", "7Z", "TAR", "LHA", "PDF", "Folders"];

/** Landing screen: drop zone, file/folder pickers and recent books. */
export function WelcomeView() {
  const r = useReader();
  const recents = () => recentBooks();
  return (
    <View class="flex-1 bg-background">
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: Math.max(titleBar().height, 36),
          paddingLeft: Math.max(titleBar().left, 12) + 8,
          paddingRight: Math.max(titleBar().right, 12) + 8,
        }}
        class="flex-row items-center border-b border-border"
      >
        <Text class="text-xs font-semibold text-muted-foreground">KMViewer</Text>
      </View>

      <Scroll
        class="flex-1"
        contentStyle={{ flexGrow: 1, justifyContent: "center", padding: 32, gap: 32, alignItems: "center" }}
      >
        <View class="w-full max-w-[760px] gap-8">
          <If when={r.loadError()}>
            <View
              role="alert"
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
              transitionDuration: 120,
              transitionTimingFunction: "ease-out",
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
              <View class="flex-row items-baseline justify-between">
                <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">
                  Recent
                </Text>
                <Text class="text-xs text-muted-foreground">{`${recents().length} books`}</Text>
              </View>
              <View class="flex-row flex-wrap gap-4">
                <Each of={recents()} key={(book) => book.path}>
                  {(book) => <RecentCard book={book()} onOpen={() => void r.openBook(book().path)} />}
                </Each>
              </View>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

function RecentCard(props: { book: RecentBook; onOpen: () => void }) {
  const progress = () =>
    props.book.pageCount > 0 ? Math.min(1, (props.book.lastPage + 1) / props.book.pageCount) : 0;
  const subtitle = () => `Page ${props.book.lastPage + 1} of ${props.book.pageCount}`;

  return (
    <View
      role="button"
      accessibilityLabel={`${props.book.title}, ${subtitle()}`}
      onPress={props.onOpen}
      onContextMenu={(e) =>
        void Menu.popup(
          [
            { label: "Open", onSelect: props.onOpen },
            { label: "Open in New Window", onSelect: () => openNewWindow(props.book.path) },
            ...(platform.desktop
              ? [{ label: "Show in File Manager", onSelect: () => void revealPath(props.book.path).catch(() => {}) }]
              : []),
            { type: "separator" },
            { label: "Remove from Recent", onSelect: () => void removeRecent(props.book.path) },
          ],
          e.pagePosition,
        )
      }
      class="w-[124px] gap-2 rounded-(--radius) p-1.5 hover:bg-accent active:opacity-80"
      style={{
        transitionProperty: "background-color, opacity",
        transitionDuration: 100,
        transitionTimingFunction: "ease-out",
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
  );
}
