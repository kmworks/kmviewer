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

/** A caret position inside a page's text: line index plus character offset
 * (`0..chars.length`, so it can sit before the first or after the last glyph). */
export interface TextPosition {
  line: number;
  offset: number;
}

export interface PositionedChar extends NormRect {
  ch: string;
}

/** Orders two positions in reading order (top line first, then left to right). */
export function comparePositions(a: TextPosition, b: TextPosition): number {
  return a.line !== b.line ? a.line - b.line : a.offset - b.offset;
}

/**
 * Nearest caret position in `line` (already rotated into display space) to
 * `(nx, ny)`. Returns `null` for an empty line.
 */
export function caretInLine(chars: readonly PositionedChar[], line: number, nx: number, ny: number): TextPosition | null {
  if (chars.length === 0) return null;
  // Judge writing direction by the whole line's box, never a single glyph:
  // narrow letters (i, l, 1) are taller than wide even in horizontal text,
  // especially in normalized portrait-page coordinates.
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const c of chars) {
    x0 = Math.min(x0, c.x);
    y0 = Math.min(y0, c.y);
    x1 = Math.max(x1, c.x + c.width);
    y1 = Math.max(y1, c.y + c.height);
  }
  const vertical = chars.length > 1 && y1 - y0 > x1 - x0;
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  chars.forEach((c, i) => {
    const center = vertical ? c.y + c.height / 2 : c.x + c.width / 2;
    const probe = vertical ? ny : nx;
    const before = probe < center;
    const offset = before ? i : i + 1;
    const dist = Math.abs(probe - center);
    if (dist < bestDist) {
      bestDist = dist;
      best = offset;
    }
  });
  return { line, offset: Math.max(0, Math.min(chars.length, best)) };
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}_'’-]/u;
// CJK scripts carry no spaces, so without a segmenter each glyph selects alone,
// matching browser double-click behavior on unsegmented ideographs.
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Expands `offset` in `text` to the word (or single CJK glyph) around it. */
export function wordRangeAt(text: string, offset: number): [number, number] {
  if (text.length === 0) return [0, 0];
  const at = Math.max(0, Math.min(text.length - 1, offset));
  const ch = text[at];
  if (CJK_CHAR.test(ch) || !WORD_CHAR.test(ch)) return [at, at + 1];
  let start = at;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
  let end = at + 1;
  while (end < text.length && WORD_CHAR.test(text[end])) end++;
  return [start, end];
}

/**
 * Joins selected lines the way mareader copies text: a line that wrapped into
 * the next rejoins without a break (dropping a trailing hyphen so split words
 * mend), while a line that ended a paragraph or `<br>` keeps its newline.
 */
export function joinCopiedLines(lines: readonly { text: string; joinsNext: boolean }[]): string {
  let out = "";
  lines.forEach((line, i) => {
    if (i === 0) {
      out = line.text;
      return;
    }
    const prev = lines[i - 1];
    if (prev.joinsNext) {
      const hyphenated = /[-\u00ad\u2010]$/.test(out);
      out = (hyphenated ? out.slice(0, -1) : out) + line.text.replace(/^\s+/, "");
    } else {
      out += `\n${line.text}`;
    }
  });
  return out;
}
