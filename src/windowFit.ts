// Computes a window frame that fits an opened book's page or spread aspect
// ratio within the current display's work area (macOS, Windows and Linux).

export interface Rect {
  origin: { x: number; y: number };
  size: { width: number; height: number };
}

export interface FitWindowInput {
  /** Probed page width and height in pixels or points (`<= 0` when unknown). */
  pageWidth: number;
  pageHeight: number;
  /** Per-book rotation in degrees (0, 90, 180, 270). */
  rotation: number;
  /** Reader layout (`"single"`, `"double"`, `"continuous"` or `"auto"`). */
  layout: string;
  /** Usable display area (`Display.visibleBounds`), in points. */
  workArea: Rect;
  /** Current outer window frame (`WindowState.bounds`), in points. */
  windowBounds: Rect;
  /** Outer frame minus content area (Win32 / GTK resize borders), in points. */
  chrome: { width: number; height: number };
  /** Minimum content size (`Window.minSize`), in points. */
  minContent: { width: number; height: number };
  /** Only enlarge a window the user may already have sized (an existing
   * placeholder window); never shrink either dimension. */
  growOnly?: boolean;
}

/** Below this frame delta (points per axis) resizing is not worth the motion. */
const MIN_RESIZE_DELTA = 24;
const MAX_WORK_WIDTH = 0.9;
const MAX_WORK_HEIGHT = 0.88;
const MIN_ASPECT = 0.45;
const MAX_ASPECT = 2.4;

/** Content aspect ratio that best fits a book in `layout`: portrait pages in
 * Auto / Double size for a two-page spread so turning past a lone cover does
 * not shrink pages; landscape pages and Single size for one page. */
export function targetContentAspect(
  pageWidth: number,
  pageHeight: number,
  rotation: number,
  layout: string,
): number | null {
  if (!(pageWidth > 0) || !(pageHeight > 0)) return null;
  const quarterTurned = Math.abs(Math.round(rotation / 90)) % 2 === 1;
  const w = quarterTurned ? pageHeight : pageWidth;
  const h = quarterTurned ? pageWidth : pageHeight;
  const pageAspect = w / h;
  let aspect: number;
  switch (layout) {
    case "single":
      aspect = pageAspect;
      break;
    case "continuous":
      aspect = Math.min(pageAspect, 1);
      break;
    case "double":
      aspect = pageAspect < 1 ? pageAspect * 2 : pageAspect;
      break;
    default:
      aspect = pageAspect < 0.9 ? pageAspect * 2 : pageAspect;
      break;
  }
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, aspect));
}

/** Returns the outer window frame to apply via `WindowRef.setBounds`, or
 * `null` when no resize is needed or possible. */
export function fitWindowToBook(input: FitWindowInput): Rect | null {
  const aspect = targetContentAspect(input.pageWidth, input.pageHeight, input.rotation, input.layout);
  if (aspect === null) return null;

  const chromeW = Math.max(0, input.chrome.width);
  const chromeH = Math.max(0, input.chrome.height);
  const workW = input.workArea.size.width;
  const workH = input.workArea.size.height;
  if (!(workW > 0) || !(workH > 0)) return null;

  const availW = Math.max(input.minContent.width, workW * MAX_WORK_WIDTH - chromeW);
  const availH = Math.max(input.minContent.height, workH * MAX_WORK_HEIGHT - chromeH);

  let contentH = Math.min(availH, availW / aspect);
  let contentW = contentH * aspect;
  if (contentW < input.minContent.width) {
    contentW = Math.min(availW, input.minContent.width);
    contentH = Math.min(availH, contentW / aspect);
  }
  if (contentH < input.minContent.height) {
    contentH = Math.min(availH, input.minContent.height);
    contentW = Math.min(availW, contentH * aspect);
  }

  if (input.growOnly) {
    const currentW = input.windowBounds.size.width - chromeW;
    const currentH = input.windowBounds.size.height - chromeH;
    if (currentW >= contentW - MIN_RESIZE_DELTA && currentH >= contentH - MIN_RESIZE_DELTA) {
      return null;
    }
    contentW = Math.min(availW, Math.max(contentW, currentW));
    contentH = Math.min(availH, Math.max(contentH, currentH));
  }

  const frameW = Math.min(workW, Math.round(contentW + chromeW));
  const frameH = Math.min(workH, Math.round(contentH + chromeH));
  if (
    Math.abs(frameW - input.windowBounds.size.width) < MIN_RESIZE_DELTA &&
    Math.abs(frameH - input.windowBounds.size.height) < MIN_RESIZE_DELTA
  ) {
    return null;
  }

  // Keep the window centered where it already sits, clamped inside the work
  // area so title-bar controls never leave the screen on any platform.
  const cx = input.windowBounds.origin.x + input.windowBounds.size.width / 2;
  const cy = input.windowBounds.origin.y + input.windowBounds.size.height / 2;
  const minX = input.workArea.origin.x;
  const minY = input.workArea.origin.y;
  const maxX = Math.max(minX, minX + workW - frameW);
  const maxY = Math.max(minY, minY + workH - frameH);
  const x = Math.round(Math.max(minX, Math.min(maxX, cx - frameW / 2)));
  const y = Math.round(Math.max(minY, Math.min(maxY, cy - frameH / 2)));

  return { origin: { x, y }, size: { width: frameW, height: frameH } };
}
