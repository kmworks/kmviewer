// EPUB font ids and labels.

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
