// Design and motion tokens shared across kmviewer's `ui` layer.

export const motion = {
  /** Floating HUD show / hide (ms). */
  hud: 180,
  /** Hover / press wash (ms). */
  press: 100,
  /** Incoming page fade (ms). */
  page: 120,
  /** Cover / scroll tap or key page turn (ms). */
  pageTurn: 260,
  /** Fade / refresh tap or key page turn (ms). */
  pageBlend: 240,
  /** Tap zone hint overlay fade (ms). */
  tapZoneHint: 300,
  /** Zoom settle transition (ms). */
  zoom: 160,
  /** Scrubber thumbnail preview fade (ms). */
  preview: 100,
  /** Thumbnail overview enter / leave (ms). */
  overlay: 160,
  /** Floating popovers and bars (Display, Find, footnote) entering (ms). */
  popover: 200,
  /** Toasts and quiet indicators entering (ms). */
  toast: 180,
  /** Scrubber preview bubble gliding along the track (ms). */
  glide: 110,
  /** Backdrop / theme color cross-fade (ms). */
  backdrop: 240,
  /** Opening progress bar indeterminate sweep (ms per pass). */
  indeterminate: 1100,
} as const;

/** Shared easing curves for style transitions and entrance motions. */
export const curves = {
  /** Decelerating curve for entrances and reveals. */
  out: "cubic-bezier(0.22, 1, 0.36, 1)",
  /** Symmetric curve for state changes (hover, selection, toggles). */
  standard: "cubic-bezier(0.2, 0, 0, 1)",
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
  settings: [
    { tag: "path", d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" },
    { tag: "circle", cx: "12", cy: "12", r: "3" },
  ],
  layoutGrid: [
    { tag: "rect", width: "7", height: "7", x: "3", y: "3", rx: "1" },
    { tag: "rect", width: "7", height: "7", x: "14", y: "3", rx: "1" },
    { tag: "rect", width: "7", height: "7", x: "14", y: "14", rx: "1" },
    { tag: "rect", width: "7", height: "7", x: "3", y: "14", rx: "1" },
  ],
  rotateCcw: [
    { tag: "path", d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" },
    { tag: "path", d: "M3 3v5h5" },
  ],
  rotateCw: [
    { tag: "path", d: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" },
    { tag: "path", d: "M21 3v5h-5" },
  ],
  search: [
    { tag: "circle", cx: "11", cy: "11", r: "8" },
    { tag: "path", d: "m21 21-4.3-4.3" },
  ],
  eye: [
    { tag: "path", d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" },
    { tag: "circle", cx: "12", cy: "12", r: "3" },
  ],
  eyeOff: [
    { tag: "path", d: "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" },
    { tag: "path", d: "M14.084 14.158a3 3 0 0 1-4.242-4.242" },
    { tag: "path", d: "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" },
    { tag: "path", d: "m2 2 20 20" },
  ],
  camera: [
    { tag: "path", d: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" },
    { tag: "circle", cx: "12", cy: "13", r: "3" },
  ],
  copy: [
    { tag: "rect", width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" },
    { tag: "path", d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" },
  ],
  fileText: [
    { tag: "path", d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" },
    { tag: "path", d: "M14 2v4a2 2 0 0 0 2 2h4" },
    { tag: "path", d: "M10 9H8" },
    { tag: "path", d: "M16 13H8" },
    { tag: "path", d: "M16 17H8" },
  ],
  info: [
    { tag: "circle", cx: "12", cy: "12", r: "10" },
    { tag: "path", d: "M12 16v-4" },
    { tag: "path", d: "M12 8h.01" },
  ],
  volume: [
    { tag: "path", d: "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" },
    { tag: "path", d: "M16 9a5 5 0 0 1 0 6" },
    { tag: "path", d: "M19.364 18.364a9 9 0 0 0 0-12.728" },
  ],
  plus: [
    { tag: "path", d: "M5 12h14" },
    { tag: "path", d: "M12 5v14" },
  ],
  type: [
    { tag: "polyline", points: "4 7 4 4 20 4 20 7" },
    { tag: "line", x1: "9", x2: "15", y1: "20", y2: "20" },
    { tag: "line", x1: "12", x2: "12", y1: "4", y2: "20" },
  ],
  check: [{ tag: "path", d: "M20 6 9 17l-5-5" }],
  chevronUp: [{ tag: "path", d: "m18 15-6-6-6 6" }],
  chevronDown: [{ tag: "path", d: "m6 9 6 6 6-6" }],
  minus: [{ tag: "path", d: "M5 12h14" }],
  sliders: [
    { tag: "line", x1: "21", x2: "14", y1: "4", y2: "4" },
    { tag: "line", x1: "10", x2: "3", y1: "4", y2: "4" },
    { tag: "line", x1: "21", x2: "12", y1: "12", y2: "12" },
    { tag: "line", x1: "8", x2: "3", y1: "12", y2: "12" },
    { tag: "line", x1: "21", x2: "16", y1: "20", y2: "20" },
    { tag: "line", x1: "12", x2: "3", y1: "20", y2: "20" },
    { tag: "line", x1: "14", x2: "14", y1: "2", y2: "6" },
    { tag: "line", x1: "8", x2: "8", y1: "10", y2: "14" },
    { tag: "line", x1: "16", x2: "16", y1: "18", y2: "22" },
  ],
  moreHorizontal: [
    { tag: "circle", cx: "12", cy: "12", r: "1" },
    { tag: "circle", cx: "19", cy: "12", r: "1" },
    { tag: "circle", cx: "5", cy: "12", r: "1" },
  ],
  list: [
    { tag: "path", d: "M3 12h.01" },
    { tag: "path", d: "M3 18h.01" },
    { tag: "path", d: "M3 6h.01" },
    { tag: "path", d: "M8 12h13" },
    { tag: "path", d: "M8 18h13" },
    { tag: "path", d: "M8 6h13" },
  ],
  bookmark: [{ tag: "path", d: "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" }],
  zap: [{ tag: "path", d: "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" }],
  hand: [
    { tag: "path", d: "M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2" },
    { tag: "path", d: "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2" },
    { tag: "path", d: "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8" },
    { tag: "path", d: "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" },
  ],
  gauge: [
    { tag: "path", d: "m12 14 4-4" },
    { tag: "path", d: "M3.34 19a10 10 0 1 1 17.32 0" },
  ],
  layers: [
    { tag: "path", d: "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" },
    { tag: "path", d: "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" },
    { tag: "path", d: "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" },
  ],
  sun: [
    { tag: "circle", cx: "12", cy: "12", r: "4" },
    { tag: "path", d: "M12 2v2" },
    { tag: "path", d: "M12 20v2" },
    { tag: "path", d: "m4.93 4.93 1.41 1.41" },
    { tag: "path", d: "m17.66 17.66 1.41 1.41" },
    { tag: "path", d: "M2 12h2" },
    { tag: "path", d: "M20 12h2" },
    { tag: "path", d: "m6.34 17.66-1.41 1.41" },
    { tag: "path", d: "m19.07 4.93-1.41 1.41" },
  ],
  moon: [{ tag: "path", d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" }],
  monitor: [
    { tag: "rect", width: "20", height: "14", x: "2", y: "3", rx: "2" },
    { tag: "line", x1: "8", x2: "16", y1: "21", y2: "21" },
    { tag: "line", x1: "12", x2: "12", y1: "17", y2: "21" },
  ],
  palette: [
    { tag: "circle", cx: "13.5", cy: "6.5", r: ".5", fill: "currentColor" },
    { tag: "circle", cx: "17.5", cy: "10.5", r: ".5", fill: "currentColor" },
    { tag: "circle", cx: "8.5", cy: "7.5", r: ".5", fill: "currentColor" },
    { tag: "circle", cx: "6.5", cy: "12.5", r: ".5", fill: "currentColor" },
    { tag: "path", d: "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" },
  ],
  sparkles: [
    { tag: "path", d: "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" },
    { tag: "path", d: "M20 3v4" },
    { tag: "path", d: "M22 5h-4" },
    { tag: "path", d: "M4 17v2" },
    { tag: "path", d: "M5 18H3" },
  ],
  lock: [
    { tag: "rect", width: "18", height: "11", x: "3", y: "11", rx: "2", ry: "2" },
    { tag: "path", d: "M7 11V7a5 5 0 0 1 10 0v4" },
  ],
  hash: [
    { tag: "line", x1: "4", x2: "20", y1: "9", y2: "9" },
    { tag: "line", x1: "4", x2: "20", y1: "15", y2: "15" },
    { tag: "line", x1: "10", x2: "8", y1: "3", y2: "21" },
    { tag: "line", x1: "16", x2: "14", y1: "3", y2: "21" },
  ],
  scanText: [
    { tag: "path", d: "M3 7V5a2 2 0 0 1 2-2h2" },
    { tag: "path", d: "M17 3h2a2 2 0 0 1 2 2v2" },
    { tag: "path", d: "M21 17v2a2 2 0 0 1-2 2h-2" },
    { tag: "path", d: "M7 21H5a2 2 0 0 1-2-2v-2" },
    { tag: "path", d: "M7 8h8" },
    { tag: "path", d: "M7 12h10" },
    { tag: "path", d: "M7 16h6" },
  ],
  mousePointer: [
    { tag: "path", d: "M12.586 12.586 19 19" },
    { tag: "path", d: "M3.688 3.037a.497.497 0 0 0-.651.651l6.5 15.999a.501.501 0 0 0 .947-.062l1.569-6.083a2 2 0 0 1 1.448-1.479l6.124-1.579a.5.5 0 0 0 .063-.947z" },
  ],
  moveHorizontal: [
    { tag: "path", d: "m18 8 4 4-4 4" },
    { tag: "path", d: "M2 12h20" },
    { tag: "path", d: "m6 8-4 4 4 4" },
  ],
  alignLeft: [
    { tag: "path", d: "M15 12H3" },
    { tag: "path", d: "M17 18H3" },
    { tag: "path", d: "M21 6H3" },
  ],
  arrowUpDown: [
    { tag: "path", d: "m21 16-4 4-4-4" },
    { tag: "path", d: "M17 20V4" },
    { tag: "path", d: "m3 8 4-4 4 4" },
    { tag: "path", d: "M7 4v16" },
  ],
  history: [
    { tag: "path", d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" },
    { tag: "path", d: "M3 3v5h5" },
    { tag: "path", d: "M12 7v5l4 2" },
  ],
  file: [
    { tag: "path", d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" },
    { tag: "path", d: "M14 2v4a2 2 0 0 0 2 2h4" },
  ],
  image: [
    { tag: "rect", width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" },
    { tag: "circle", cx: "9", cy: "9", r: "2" },
    { tag: "path", d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" },
  ],
  download: [
    { tag: "path", d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" },
    { tag: "polyline", points: "7 10 12 15 17 10" },
    { tag: "line", x1: "12", x2: "12", y1: "15", y2: "3" },
  ],
  appWindow: [
    { tag: "rect", x: "2", y: "4", width: "20", height: "16", rx: "2" },
    { tag: "path", d: "M10 4v4" },
    { tag: "path", d: "M2 8h20" },
    { tag: "path", d: "M6 4v4" },
  ],
  chevronFirst: [
    { tag: "path", d: "m17 18-6-6 6-6" },
    { tag: "path", d: "M7 6v12" },
  ],
  chevronLast: [
    { tag: "path", d: "m7 18 6-6-6-6" },
    { tag: "path", d: "M17 6v12" },
  ],
  contrast: [
    { tag: "circle", cx: "12", cy: "12", r: "10" },
    { tag: "path", d: "M12 18a6 6 0 0 0 0-12v12z" },
  ],
  keyboard: [
    { tag: "rect", width: "20", height: "16", x: "2", y: "4", rx: "2" },
    { tag: "path", d: "M6 8h.001" },
    { tag: "path", d: "M10 8h.001" },
    { tag: "path", d: "M14 8h.001" },
    { tag: "path", d: "M18 8h.001" },
    { tag: "path", d: "M8 12h.001" },
    { tag: "path", d: "M12 12h.001" },
    { tag: "path", d: "M16 12h.001" },
    { tag: "path", d: "M7 16h10" },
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
