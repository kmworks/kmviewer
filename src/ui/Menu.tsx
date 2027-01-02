import { type JSX, platform, Text, token, View } from "nsh";
import {
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
  Submenu as BaseSubmenu,
} from "nsh/base";
import { Icon } from "./Icon";
import { curves, type IconName, motion, sizes } from "./tokens";

/** One row (or group divider) of an `ActionMenu`. */
export type MenuEntry =
  | { type: "separator" }
  | {
      type?: "item";
      label: string;
      icon?: IconName;
      /** Chord in `keymap` syntax (`"mod+i"`), rendered right-aligned for the platform. */
      shortcut?: string;
      checked?: boolean;
      disabled?: boolean;
      destructive?: boolean;
      onSelect?: () => void;
      /** Nested entries turn this row into a cascading submenu. */
      items?: MenuEntry[];
    };

const MAC_GLYPHS: Record<string, string> = {
  mod: "⌘",
  shift: "⇧",
  alt: "⌥",
  ctrl: "⌃",
  backspace: "⌫",
  delete: "⌦",
  enter: "↩",
  escape: "⎋",
  tab: "⇥",
  left: "←",
  right: "→",
  up: "↑",
  down: "↓",
  plus: "+",
  minus: "−",
};

const KEY_NAMES: Record<string, string> = {
  space: "Space",
  pageup: "PgUp",
  pagedown: "PgDn",
  home: "Home",
  end: "End",
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  delete: "Del",
  tab: "Tab",
  plus: "+",
  minus: "-",
};

const MODIFIERS = ["ctrl", "alt", "shift", "mod"];

// Shifted punctuation reads as the character it types (`?`, not `⇧/`).
const SHIFTED_CHARS: Record<string, string> = {
  "/": "?",
  ",": "<",
  ".": ">",
  ";": ":",
  "'": "\"",
  "[": "{",
  "]": "}",
  "\\": "|",
};

/** Formats a `keymap` chord for display (`"mod+shift+c"` → `"⇧⌘C"` on macOS, `"Ctrl+Shift+C"` elsewhere). */
export function shortcutHint(chord: string): string {
  const parts = chord.split("+");
  const mods = MODIFIERS.filter((m) => parts.includes(m));
  const keys = parts.filter((p) => !MODIFIERS.includes(p));
  if (keys.length === 1 && mods.length === 1 && mods[0] === "shift" && SHIFTED_CHARS[keys[0]]) {
    return SHIFTED_CHARS[keys[0]];
  }
  if (platform.os === "macos") {
    // Apple HIG modifier order: Control, Option, Shift, Command, then the key.
    const glyphs = mods.map((m) => MAC_GLYPHS[m]);
    const labels = keys.map((p) => MAC_GLYPHS[p] ?? KEY_NAMES[p] ?? p.toUpperCase());
    return [...glyphs, ...labels].join("");
  }
  return parts
    .map((p) => {
      if (p === "mod" || p === "ctrl") return "Ctrl";
      if (p === "alt") return "Alt";
      if (p === "shift") return "Shift";
      return KEY_NAMES[p] ?? MAC_GLYPHS[p] ?? p.charAt(0).toUpperCase() + p.slice(1);
    })
    .join("+");
}

// Highlights follow the menu popup's `--radius` card with concentric inner corners.
const rowClass =
  "h-8 flex-row items-center gap-2 rounded-[6px] px-2 hover:bg-accent focus:bg-accent active:bg-accent disabled:opacity-40";

const rowTransition = {
  transitionProperty: "background-color",
  transitionDuration: motion.press,
  transitionTimingFunction: curves.standard,
};

type ItemEntry = Extract<MenuEntry, { label: string }>;

function EntryRow(props: { entry: ItemEntry; submenu?: boolean }) {
  const e = props.entry;
  return (
    <>
      {e.checked !== undefined ? (
        <View class="size-4 items-center justify-center">
          <If when={e.checked}>
            <Icon name="check" size={sizes.iconSm} tint={token("popover-foreground")} />
          </If>
        </View>
      ) : e.icon ? (
        <Icon
          name={e.icon}
          size={sizes.iconSm}
          tint={e.destructive ? token("destructive") : token("muted-foreground")}
        />
      ) : null}
      <Text class={`flex-1 text-xs ${e.destructive ? "text-destructive" : "text-popover-foreground"}`}>{e.label}</Text>
      {e.shortcut ? <Text class="pl-4 text-[11px] text-muted-foreground">{shortcutHint(e.shortcut)}</Text> : null}
      {props.submenu ? <Icon name="chevronRight" size={sizes.iconSm} tint={token("muted-foreground")} /> : null}
    </>
  );
}

function renderEntries(entries: readonly MenuEntry[]): JSX.Element[] {
  return entries.map((entry) => {
    if (entry.type === "separator") {
      return <BaseMenuSeparator class="mx-1 my-1 h-px bg-border" />;
    }
    if (entry.items) {
      return (
        <BaseSubmenu
          disabled={entry.disabled}
          offset={4}
          trigger={
            <BaseMenuItem disabled={entry.disabled} class={rowClass} style={rowTransition}>
              <EntryRow entry={entry} submenu />
            </BaseMenuItem>
          }
        >
          {renderEntries(entry.items)}
        </BaseSubmenu>
      );
    }
    return (
      <BaseMenuItem
        disabled={entry.disabled}
        destructive={entry.destructive}
        checked={entry.checked}
        onSelect={entry.onSelect}
        class={rowClass}
        style={rowTransition}
      >
        <EntryRow entry={entry} />
      </BaseMenuItem>
    );
  });
}

/** In-app popup menu built on `nsh/base`'s `Menu`, styled like the reader's
 * popovers so toolbar menus match the app instead of the OS menu chrome. */
export function ActionMenu(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: JSX.Element;
  /** Read on each opening so items reflect current state. */
  items: () => readonly MenuEntry[];
  align?: "start" | "end";
  placement?: "top" | "bottom";
  testID?: string;
}) {
  return (
    <BaseMenu
      testID={props.testID}
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      presentation="popover"
      placement={props.placement ?? "bottom"}
      align={props.align ?? "end"}
      offset={8}
      margin={12}
      trigger={props.trigger}
      popupClass="min-w-[216px] rounded-(--radius) border border-border bg-popover/75 p-1 shadow-lg"
      popupStyle={{
        glassEffect: "regular",
        backdropFilter: "blur(24px)",
      }}
    >
      {renderEntries(props.items())}
    </BaseMenu>
  );
}
