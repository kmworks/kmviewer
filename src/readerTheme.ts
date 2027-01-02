// Unified reader themes shared by comics, PDFs, EPUBs and reader chrome.
// Each theme choice resolves to a light or dark paper/ink palette following
// the app's color scheme (`system`, `light` or `dark`), modeled on KMReader.

import { colorScheme, token } from "nsh";
import type { ColorSchemePreference, ReaderThemeChoice } from "kmviewer-native";
import type { SegmentOption } from "./ui/SegmentedControl";

export const COLOR_SCHEMES: readonly SegmentOption<ColorSchemePreference>[] = [
  { value: "system", label: "System", icon: "monitor" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
];

export const READER_THEMES: readonly { value: ReaderThemeChoice; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "quiet", label: "Quiet" },
  { value: "sepia", label: "Sepia" },
  { value: "green", label: "Green" },
];

const PALETTE_TOKENS = {
  "default-light": { paper: "theme-default-light-bg", ink: "theme-default-light-fg" },
  "default-dark": { paper: "theme-default-dark-bg", ink: "theme-default-dark-fg" },
  "quiet-light": { paper: "theme-quiet-light-bg", ink: "theme-quiet-light-fg" },
  "quiet-dark": { paper: "theme-quiet-dark-bg", ink: "theme-quiet-dark-fg" },
  "sepia-light": { paper: "theme-sepia-light-bg", ink: "theme-sepia-light-fg" },
  "sepia-dark": { paper: "theme-sepia-dark-bg", ink: "theme-sepia-dark-fg" },
  "green-light": { paper: "theme-green-light-bg", ink: "theme-green-light-fg" },
  "green-dark": { paper: "theme-green-dark-bg", ink: "theme-green-dark-fg" },
} as const;

export interface ResolvedReaderTheme {
  choice: ReaderThemeChoice;
  scheme: "light" | "dark";
  /** Paper color behind pages and inside GPU-rendered EPUB / PDF pages. */
  paper: string;
  /** Body ink color for GPU-rendered EPUB / PDF pages and quiet backdrop text. */
  ink: string;
  isDark: boolean;
  /** Tinted light paper that comic pages multiply onto (Light Sepia / Light Green). */
  multiply: boolean;
}

/** Resolves `choice` for a concrete `"light"` or `"dark"` scheme (reactive via `token`). */
export function resolveReaderTheme(
  choice: ReaderThemeChoice,
  scheme: "light" | "dark",
): ResolvedReaderTheme {
  const tokens = PALETTE_TOKENS[`${choice}-${scheme}`];
  return {
    choice,
    scheme,
    paper: token(tokens.paper),
    ink: token(tokens.ink),
    isDark: scheme === "dark",
    multiply: scheme === "light" && (choice === "sepia" || choice === "green"),
  };
}

/** Reactive resolver for the app's current preferences and effective color scheme. */
export function activeReaderTheme(
  choice: ReaderThemeChoice,
  preferredScheme: ColorSchemePreference,
): ResolvedReaderTheme {
  const scheme = preferredScheme === "system" ? colorScheme() : preferredScheme;
  return resolveReaderTheme(choice, scheme);
}
