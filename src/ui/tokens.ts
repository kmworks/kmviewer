// Design and motion tokens shared across kmviewer's `ui` layer.

export const motion = {
  /** Floating HUD show / hide (ms). */
  hud: 180,
  /** Hover / press wash (ms). */
  press: 100,
  /** Incoming page fade (ms). */
  page: 120,
  /** Zoom settle transition (ms). */
  zoom: 160,
} as const;

export const sizes = {
  iconSm: 14,
  iconMd: 16,
  iconLg: 20,
  controlSm: 28,
  controlMd: 32,
} as const;

export type LucideElement = { tag: string; [attr: string]: string };

// Lucide icon path data (ISC License, https://lucide.dev).
export const lucidePaths = {
  bookOpen: [
    { tag: "path", d: "M12 7v14" },
    { tag: "path", d: "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" },
  ],
  folderOpen: [
    { tag: "path", d: "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" },
  ],
  chevronLeft: [{ tag: "path", d: "m15 18-6-6 6-6" }],
  chevronRight: [{ tag: "path", d: "m9 18 6-6-6-6" }],
  chevronsLeft: [
    { tag: "path", d: "m11 17-5-5 5-5" },
    { tag: "path", d: "m18 17-5-5 5-5" },
  ],
  chevronsRight: [
    { tag: "path", d: "m6 17 5-5-5-5" },
    { tag: "path", d: "m13 17 5-5-5-5" },
  ],
  x: [
    { tag: "path", d: "M18 6 6 18" },
    { tag: "path", d: "m6 6 12 12" },
  ],
  maximize: [
    { tag: "path", d: "M8 3H5a2 2 0 0 0-2 2v3" },
    { tag: "path", d: "M21 8V5a2 2 0 0 0-2-2h-3" },
    { tag: "path", d: "M3 16v3a2 2 0 0 0 2 2h3" },
    { tag: "path", d: "M16 21h3a2 2 0 0 0 2-2v-3" },
  ],
  minimize: [
    { tag: "path", d: "M8 3v3a2 2 0 0 1-2 2H3" },
    { tag: "path", d: "M21 8h-3a2 2 0 0 1-2-2V3" },
    { tag: "path", d: "M3 16h3a2 2 0 0 1 2 2v3" },
    { tag: "path", d: "M16 21v-3a2 2 0 0 1 2-2h3" },
  ],
  square: [{ tag: "rect", width: "18", height: "18", x: "3", y: "3", rx: "2" }],
  columns: [
    { tag: "rect", width: "18", height: "18", x: "3", y: "3", rx: "2" },
    { tag: "path", d: "M12 3v18" },
  ],
  scrollText: [
    { tag: "path", d: "M15 12h-5" },
    { tag: "path", d: "M15 8h-5" },
    { tag: "path", d: "M19 17V5a2 2 0 0 0-2-2H4" },
    { tag: "path", d: "M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3" },
  ],
  arrowLeftRight: [
    { tag: "path", d: "M8 3 4 7l4 4" },
    { tag: "path", d: "M4 7h16" },
    { tag: "path", d: "m16 21 4-4-4-4" },
    { tag: "path", d: "M20 17H4" },
  ],
  arrowRightLeft: [
    { tag: "path", d: "m16 3 4 4-4 4" },
    { tag: "path", d: "M20 7H4" },
    { tag: "path", d: "m8 21-4-4 4-4" },
    { tag: "path", d: "M4 17h16" },
  ],
  zoomIn: [
    { tag: "circle", cx: "11", cy: "11", r: "8" },
    { tag: "line", x1: "21", x2: "16.65", y1: "21", y2: "16.65" },
    { tag: "line", x1: "11", x2: "11", y1: "8", y2: "14" },
    { tag: "line", x1: "8", x2: "14", y1: "11", y2: "11" },
  ],
  zoomOut: [
    { tag: "circle", cx: "11", cy: "11", r: "8" },
    { tag: "line", x1: "21", x2: "16.65", y1: "21", y2: "16.65" },
    { tag: "line", x1: "8", x2: "14", y1: "11", y2: "11" },
  ],
  fit: [
    { tag: "path", d: "M15 3h6v6" },
    { tag: "path", d: "M9 21H3v-6" },
    { tag: "path", d: "M21 3l-7 7" },
    { tag: "path", d: "M3 21l7-7" },
  ],
  trash: [
    { tag: "path", d: "M3 6h18" },
    { tag: "path", d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" },
    { tag: "path", d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" },
  ],
  clock: [
    { tag: "circle", cx: "12", cy: "12", r: "10" },
    { tag: "polyline", points: "12 6 12 12 16 14" },
  ],
} as const satisfies Record<string, readonly LucideElement[]>;

export type IconName = keyof typeof lucidePaths;

/** SVG `data:` URI of an icon (for native menu items). */
export function iconSvgUri(name: IconName): string {
  const body = (lucidePaths[name] as readonly LucideElement[])
    .map(({ tag, ...attrs }) => {
      const written = Object.entries(attrs)
        .map(([k, v]) => `${k}="${v}"`)
        .join(" ");
      return `<${tag} ${written}/>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
