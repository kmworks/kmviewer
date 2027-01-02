import { effect, keymap, Scroll, signal, Text, token, View } from "nsh";
import { titleBar } from "nsh/desktop";
import { useReader } from "../reader";
import { IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { shortcutHint } from "../ui/Menu";
import { enterMotion } from "../ui/Motion";
import { motion, sizes } from "../ui/tokens";
import { WindowDragStrip } from "../ui/WindowDragStrip";

interface ShortcutRow {
  label: string;
  /** Chords in `keymap` syntax, formatted for the platform by `shortcutHint`. */
  chords: readonly string[];
}

interface ShortcutSection {
  title: string;
  rows: readonly ShortcutRow[];
}

const CARD_NARROW_W = 540;
const CARD_WIDE_W = 740;
const HEADER_H = 40;
const FOOTER_H = 34;

/** Centered keyboard-shortcut cheat sheet toggled with `?` / `H`. Lists only
 * the shortcuts that apply to the current screen, book format, layout and
 * reading direction, mirroring KMReader's keyboard help overlay. */
export function KeyboardShortcutsOverlay() {
  const r = useReader();
  const viewport = signal({ width: 0, height: 0 });
  const close = () => r.setShortcutsOpen(false);

  // Window keymaps run before native overlay handling, so bind Escape while
  // open (a dialog opened above it binds later and still closes first).
  effect(() => {
    if (!r.isShortcutsOpen()) return;
    keymap.bind({ escape: close }, { when: "always", overFocused: true });
  });

  const contextLabel = () => {
    const info = r.bookInfo();
    if (!info) return "No book open";
    const kind = info.epub ? "Book" : info.format === "pdf" ? "PDF" : "Comic";
    const direction = r.settings().direction === "rtl" ? "Right to Left" : "Left to Right";
    return `${kind} · ${direction}`;
  };

  const sections = (): ShortcutSection[] => {
    if (!r.currentBook()) {
      return [
        {
          title: "Welcome",
          rows: [
            { label: "Open file", chords: ["o", "mod+o"] },
            { label: "Open folder", chords: ["shift+o", "mod+shift+o"] },
            { label: "Select recent book", chords: ["left", "right", "up", "down"] },
            { label: "First / last recent", chords: ["home", "end"] },
            { label: "Open selected book", chords: ["enter", "space"] },
          ],
        },
        { title: "App", rows: appRows(true) },
      ];
    }

    const s = r.settings();
    const rtl = s.direction === "rtl";
    const isEpub = r.isEpub();
    const isPdf = r.isPdf();
    const isPages = !isEpub;

    const navigation: ShortcutRow[] = [
      { label: "Next page", chords: [rtl ? "left" : "right", rtl ? "a" : "d", "space", "down", "j", "pagedown"] },
      {
        label: "Previous page",
        chords: [rtl ? "right" : "left", rtl ? "d" : "a", "shift+space", "up", "k", "pageup"],
      },
      { label: "First / last page", chords: ["home", "end"] },
      { label: "Go to page", chords: ["mod+g"] },
    ];
    if (isPages && (s.layout === "double" || s.layout === "auto")) {
      navigation.push({
        label: "Shift spread one page",
        chords: ["shift+left", "shift+right", "mod+left", "mod+right"],
      });
    }

    const view: ShortcutRow[] = [
      { label: "Single / Double / Scroll / Auto layout", chords: ["1", "2", "3", "4"] },
      { label: "Toggle reading direction", chords: ["r"] },
      { label: isPages && !isPdf ? "Thumbnail overview" : "Contents & bookmarks", chords: ["t", "mod+t"] },
    ];
    if (isPages) {
      view.push({ label: "Zoom in / out / reset", chords: ["mod+plus", "mod+minus", "mod+0"] });
      view.push({ label: "Rotate left / right / reset", chords: ["mod+l", "mod+r", "\\"] });
    }
    if (isPages && !isPdf) {
      view.push({ label: "Image loupe", chords: ["u", "mod+u"] });
    }
    view.push({ label: "Toggle full screen", chords: ["f"] });

    const book: ShortcutRow[] = [];
    if (r.ocrEnabled()) {
      book.push({ label: "Find in book", chords: ["mod+f"] });
      book.push({ label: "Copy selected text", chords: ["mod+c"] });
    }
    if (isPages) {
      book.push({ label: "Export page", chords: ["mod+s"] });
      book.push({ label: "Copy page image", chords: ["mod+shift+c"] });
      book.push({ label: "Hide page", chords: ["mod+backspace"] });
    }
    book.push({ label: "Book info & notes", chords: ["mod+i"] });

    return [
      { title: "Navigation", rows: navigation },
      { title: "View", rows: view },
      { title: "Book", rows: book },
      { title: "App", rows: appRows(false) },
    ];
  };

  const padTop = () => Math.max(16, titleBar().height);
  const padLeft = () => Math.max(16, titleBar().left + 12);
  const padRight = () => Math.max(16, titleBar().right + 12);
  const availableW = () => viewport().width - padLeft() - padRight();
  // Reader sections split into two balanced columns when the window is wide
  // enough so the whole cheat sheet fits without scrolling.
  const twoColumns = () => sections().length > 2 && availableW() >= CARD_WIDE_W;
  const cardWidth = () =>
    twoColumns() ? CARD_WIDE_W : Math.min(CARD_NARROW_W, Math.max(280, availableW()));
  const cardMaxH = () => Math.max(240, viewport().height - padTop() - 20);
  const bodyMaxH = () => Math.max(140, cardMaxH() - HEADER_H - FOOTER_H - 32);

  const renderSection = (section: ShortcutSection) => (
    <View class="gap-1">
      <Text class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {section.title}
      </Text>
      {section.rows.map((row) => (
        <View class="min-h-[24px] flex-row items-center justify-between gap-2.5">
          <Text class="shrink text-xs text-popover-foreground">{row.label}</Text>
          <View class="flex-row flex-wrap items-center justify-end gap-1">
            {row.chords.map((chord, i) => (
              <View class="flex-row items-center gap-1">
                {i > 0 ? <Text class="text-[10px] text-muted-foreground">/</Text> : null}
                <View class="min-w-[22px] items-center justify-center rounded-[5px] border border-border bg-muted px-1.5 py-0.5">
                  <Text class="text-[11px] font-medium text-foreground">{shortcutHint(chord)}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );

  const renderBody = () => {
    const all = sections();
    if (!twoColumns()) {
      return <View class="gap-3.5">{all.map(renderSection)}</View>;
    }
    // Navigation + Book on the left, View + App on the right.
    const left = all.filter((_, i) => i % 2 === 0);
    const right = all.filter((_, i) => i % 2 === 1);
    return (
      <View class="flex-row items-start gap-5">
        <View class="min-w-0 flex-1 gap-3.5">{left.map(renderSection)}</View>
        <View class="min-w-0 flex-1 gap-3.5">{right.map(renderSection)}</View>
      </View>
    );
  };

  return (
    <If when={r.isShortcutsOpen()}>
      <View
        testID="shortcuts-backdrop"
        onPress={close}
        onLayout={(e) => viewport.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
        style={[
          {
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            paddingTop: padTop(),
            paddingBottom: 20,
            paddingLeft: padLeft(),
            paddingRight: padRight(),
            backdropFilter: "blur(8px)",
          },
          enterMotion({ duration: motion.overlay }),
        ]}
        class="items-center justify-center bg-reader-canvas/60"
      >
        <WindowDragStrip testID="shortcuts-drag-strip" />
        <View
          testID="shortcuts-overlay"
          role="dialog"
          accessibilityLabel="Keyboard shortcuts"
          onPress={() => {}}
          style={{
            width: cardWidth(),
            maxHeight: cardMaxH(),
            glassEffect: "regular",
            backdropFilter: "blur(24px)",
          }}
          class="gap-3 rounded-(--radius) border border-border bg-popover/85 p-4 shadow-lg"
        >
          <View class="flex-row items-center justify-between gap-3">
            <View class="min-w-0 flex-1 gap-0.5">
              <View class="flex-row items-center gap-2">
                <Icon name="keyboard" size={sizes.iconMd} tint={token("popover-foreground")} />
                <Text role="header" class="text-sm font-semibold text-popover-foreground">
                  Keyboard Shortcuts
                </Text>
              </View>
              <Text class="line-clamp-1 text-[11px] text-muted-foreground">{contextLabel()}</Text>
            </View>
            <IconButton icon="x" label="Close shortcuts" variant="ghost" onPress={close} />
          </View>

          <Scroll style={{ maxHeight: bodyMaxH() }} contentStyle={{ gap: 14 }}>
            {renderBody()}
          </Scroll>

          <View class="border-t border-border pt-2.5">
            <Text class="text-[11px] text-muted-foreground">
              {`Press ${shortcutHint("shift+/")} or ${shortcutHint("h")} to toggle · Click outside or press Esc to close`}
            </Text>
          </View>
        </View>
      </View>
    </If>
  );
}

function appRows(welcome: boolean): ShortcutRow[] {
  return [
    { label: "New window", chords: ["mod+n"] },
    ...(welcome ? [] : [{ label: "Open file / folder", chords: ["mod+o", "mod+shift+o"] }]),
    { label: "Settings", chords: ["mod+,"] },
    { label: "Show / hide shortcuts", chords: ["shift+/", "h"] },
    { label: welcome ? "Close window" : "Back / close window", chords: ["escape"] },
  ];
}
