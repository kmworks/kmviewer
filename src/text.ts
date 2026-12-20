// Pure geometry helpers for Live Text (OCR) selection and highlights.

export interface NormRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Maps a normalized rect in unrotated page space into clockwise-rotated space. */
export function rotateNormRect(r: NormRect, rotation: number): NormRect {
  switch (((rotation % 360) + 360) % 360) {
    case 90:
      return { x: 1 - r.y - r.height, y: r.x, width: r.height, height: r.width };
    case 180:
      return { x: 1 - r.x - r.width, y: 1 - r.y - r.height, width: r.width, height: r.height };
    case 270:
      return { x: r.y, y: 1 - r.x - r.width, width: r.height, height: r.width };
    default:
      return r;
  }
}

export function rectsIntersect(a: NormRect, b: NormRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function normalizeRect(x0: number, y0: number, x1: number, y1: number): NormRect {
  const x = Math.max(0, Math.min(x0, x1));
  const y = Math.max(0, Math.min(y0, y1));
  const right = Math.min(1, Math.max(x0, x1));
  const bottom = Math.min(1, Math.max(y0, y1));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}
