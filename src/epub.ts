// EPUB reader helpers: reading themes (colors from theme tokens) and font ids.

import { token } from "nsh";

export type EpubThemeId = "publisher" | "day" | "sepia" | "night";

export const EPUB_THEMES: readonly { id: EpubThemeId; label: string }[] = [
  { id: "publisher", label: "Publisher" },
  { id: "day", label: "Day" },
  { id: "sepia", label: "Sepia" },
  { id: "night", label: "Night" },
];

export interface EpubThemeView {
  /** Backdrop behind rendered pages (matches the Rust paper color). */
  backdrop: string;
  /** Text color used on theme swatches. */
  ink: string;
}

/** Theme backdrop/ink for TSX; Rust composites pages with the same palette. */
export function epubThemeView(theme: string): EpubThemeView {
  switch (theme) {
    case "publisher":
    case "day":
      return { backdrop: token("epub-day-bg"), ink: token("epub-day-fg") };
    case "sepia":
      return { backdrop: token("epub-sepia-bg"), ink: token("epub-sepia-fg") };
    default:
      return { backdrop: token("epub-night-bg"), ink: token("epub-night-fg") };
  }
}

export const SYSTEM_FAMILY_PREFIX = "family:";

export const BUILTIN_FONTS: readonly { id: string; label: string; hint: string }[] = [
  { id: "", label: "Publisher", hint: "Keep the book's own fonts" },
  { id: "serif", label: "Literata", hint: "Bundled serif for long reading" },
  { id: "sans", label: "Inter", hint: "Bundled clean sans-serif" },
  { id: "system-serif", label: "System Serif", hint: "Your platform's default serif" },
  { id: "system-sans", label: "System Sans", hint: "Your platform's default sans-serif" },
];

export function systemFontId(family: string): string {
  return `${SYSTEM_FAMILY_PREFIX}${family}`;
}

/** Short display name for `AppPreferences.epubFontFamily`. */
export function epubFontLabel(id: string): string {
  const builtin = BUILTIN_FONTS.find((f) => f.id === id);
  if (builtin) return builtin.label;
  if (id.startsWith(SYSTEM_FAMILY_PREFIX)) return id.slice(SYSTEM_FAMILY_PREFIX.length);
  return id || "Publisher";
}
