import { cleanup, effect, keymap, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import {
  bookInfo,
  closeBook,
  currentPage,
  firstPage,
  flushProgressSave,
  goToPage,
  hudVisible,
  lastPage,
  resetZoom,
  setGoToOpen,
  setHudVisible,
  settings,
  stepReading,
  toggleDirection,
  toggleHud,
  updateSettings,
  zoomIn,
  zoomOut,
} from "../store";
import { ContinuousViewport } from "./ContinuousViewport";
import { GoToPageDialog } from "./GoToPageDialog";
import { PagedViewport } from "./PagedViewport";
import { ReaderHud } from "./ReaderHud";

const HUD_IDLE_MS = 2600;

/** The open book: viewport, auto-hiding HUD, keyboard shortcuts and context menu. */
export function ReaderView(props: { onToggleFullScreen: () => void }) {
  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleHide = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      setHudVisible(false);
    }, HUD_IDLE_MS);
  };

  const interact = () => {
    if (!hudVisible()) setHudVisible(true);
    scheduleHide();
  };

  effect(() => {
    scheduleHide();
    cleanup(() => {
      if (hideTimer) clearTimeout(hideTimer);
      flushProgressSave();
    });
  });

  // Reader keyboard shortcuts. Arrows follow reading direction; Space always
  // advances in reading order.
  effect(() => {
    const forwardKey = () => stepReading(1);
    const backwardKey = () => stepReading(-1);
    const leftKey = () => stepReading(settings().direction === "rtl" ? 1 : -1);
    const rightKey = () => stepReading(settings().direction === "rtl" ? -1 : 1);
    const opts = { when: "notEditing" as const, overFocused: "pointer" as const };
    keymap.bind(
      {
        left: leftKey,
        right: rightKey,
        a: leftKey,
        d: rightKey,
        up: backwardKey,
        down: forwardKey,
        k: backwardKey,
        j: forwardKey,
        pageup: backwardKey,
        pagedown: forwardKey,
        space: forwardKey,
        "shift+space": backwardKey,
        home: firstPage,
        end: lastPage,
        "1": () => updateSettings({ layout: "single" }),
        "2": () => updateSettings({ layout: "double" }),
        "3": () => updateSettings({ layout: "continuous" }),
        r: toggleDirection,
        h: toggleHud,
        tab: toggleHud,
        "mod+g": () => setGoToOpen(true),
        "mod+plus": zoomIn,
        "mod+minus": zoomOut,
        "mod+0": resetZoom,
        f: props.onToggleFullScreen,
        escape: () => {
          if (hudVisible() === false) setHudVisible(true);
          else closeBook();
        },
      },
      opts,
    );
  });

  const contextMenu = (): MenuItem[] => {
    const s = settings();
    const info = bookInfo();
    const total = info?.pageCount ?? 0;
    return [
      { label: "Previous Page", shortcut: "pageup", disabled: currentPage() <= 0, onSelect: () => stepReading(-1) },
      {
        label: "Next Page",
        shortcut: "pagedown",
        disabled: currentPage() >= total - 1,
        onSelect: () => stepReading(1),
      },
      { label: "Go to Page…", shortcut: "mod+g", onSelect: () => setGoToOpen(true) },
      { type: "separator" },
      {
        label: "Layout",
        submenu: [
          { label: "Single Page", checked: s.layout === "single", onSelect: () => updateSettings({ layout: "single" }) },
          { label: "Double Page", checked: s.layout === "double", onSelect: () => updateSettings({ layout: "double" }) },
          {
            label: "Continuous Scroll",
            checked: s.layout === "continuous",
            onSelect: () => updateSettings({ layout: "continuous" }),
          },
        ],
      },
      {
        label: "Direction",
        submenu: [
          { label: "Right to Left (Manga)", checked: s.direction === "rtl", onSelect: () => updateSettings({ direction: "rtl" }) },
          { label: "Left to Right", checked: s.direction === "ltr", onSelect: () => updateSettings({ direction: "ltr" }) },
        ],
      },
      {
        label: "Fit",
        submenu: [
          { label: "Fit Page", checked: s.fit === "page", onSelect: () => updateSettings({ fit: "page" }) },
          { label: "Fit Width", checked: s.fit === "width", onSelect: () => updateSettings({ fit: "width" }) },
          { label: "Fit Height", checked: s.fit === "height", onSelect: () => updateSettings({ fit: "height" }) },
          { label: "Original Size", checked: s.fit === "original", onSelect: () => updateSettings({ fit: "original" }) },
        ],
      },
      { type: "separator" },
      { label: "Close Book", onSelect: closeBook },
    ];
  };

  const pageRange = () => {
    const info = bookInfo();
    return info ? `${info.title} — ${currentPage() + 1}/${info.pageCount}` : "";
  };

  return (
    <View
      class="flex-1 bg-reader-canvas"
      accessibilityLabel={pageRange()}
      onContextMenu={(e) => void Menu.popup(contextMenu(), e.pagePosition)}
      onMouseMove={(e) => {
        const y = e.pagePosition.y;
        if (y < 64) interact();
      }}
    >
      {settings().layout === "continuous" ? (
        <ContinuousViewport onInteract={interact} />
      ) : (
        <PagedViewport onInteract={interact} />
      )}

      <ReaderHud onClose={closeBook} onToggleFullScreen={props.onToggleFullScreen} />

      {/* Quiet shortcut hint shown only on the first page while HUD is visible. */}
      <If when={hudVisible() && currentPage() === 0 && settings().layout !== "continuous"}>
        <View style={{ position: "absolute", bottom: 72, left: 0, right: 0, alignItems: "center", pointerEvents: "none" }}>
          <View class="rounded-full bg-reader-hud/70 px-3 py-1">
            <Text class="text-[11px] text-reader-muted">
              {settings().direction === "rtl"
                ? "Right-to-left · ← next · Space next · click center for controls"
                : "Left-to-right · → next · Space next · click center for controls"}
            </Text>
          </View>
        </View>
      </If>

      <GoToPageDialog />
    </View>
  );
}
