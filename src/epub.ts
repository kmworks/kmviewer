// Reading palettes (paper/ink colours from theme tokens, fed to the GPU page
// shader) and EPUB font ids.

import { token } from "nsh";

export type EpubThemeId = "publisher" | "day" | "sepia" | "night";

export const EPUB_THEMES: readonly { id: EpubThemeId; label: string }[] = [
  { id: "publisher", label: "Publisher" },
  { id: "day", label: "Day" },
  { id: "sepia", label: "Sepia" },
  { id: "night", label: "Night" },
];

/** Paper and ink colours handed to the GPU page shader as uniforms. */
export interface PagePalette {
  /** Paper colour behind and within the page (also the reader backdrop). */
  paper: string;
  /** Body ink colour grey pixels map to. */
  ink: string;
}

export interface EpubThemeView extends PagePalette {
  /** Backdrop behind rendered pages (matches the shader's paper colour). */
  backdrop: string;
}

/** Theme palette for text EPUBs; the GPU shader recolours pages live. */
export function epubThemeView(theme: string): EpubThemeView {
  const palette = epubPalette(theme);
  return { ...palette, backdrop: palette.paper };
}

/** Paper/ink palette for an EPUB theme id. */
export function epubPalette(theme: string): PagePalette {
  switch (theme) {
    case "publisher":
    case "day":
      return { paper: token("epub-day-bg"), ink: token("epub-day-fg") };
    case "sepia":
      return { paper: token("epub-sepia-bg"), ink: token("epub-sepia-fg") };
    default:
      return { paper: token("epub-night-bg"), ink: token("epub-night-fg") };
  }
}

/**
 * Paper/ink palette for PDF pages, following the reader's backdrop style so
 * dark mode no longer leaves PDFs blinding white and sepia warms the sheet.
 * `"white"` and `"blurred"` keep the PDF's original colours untouched.
 */
export function pdfPalette(backgroundStyle: string): { palette: PagePalette; themed: boolean } {
  switch (backgroundStyle) {
    case "sepia":
      return { palette: { paper: token("reader-canvas-sepia"), ink: token("epub-sepia-fg") }, themed: true };
    case "white":
    case "blurred":
      return { palette: { paper: token("reader-canvas-white"), ink: token("epub-day-fg") }, themed: false };
    case "gray":
      return { palette: { paper: token("reader-canvas-gray"), ink: token("reader-foreground") }, themed: true };
    case "black":
      return { palette: { paper: token("reader-canvas-black"), ink: token("reader-foreground") }, themed: true };
    default:
      return { palette: { paper: token("epub-night-bg"), ink: token("epub-night-fg") }, themed: true };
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
