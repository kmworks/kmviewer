import { computed, View } from "nsh";
import type { NormRect } from "../text";
import { GpuPage } from "./GpuPage";

/** Tile edge in device pixels; keeps each GPU texture small and bounded. */
const TILE = 768;
/** Most tiles mounted for one page at once (bounds GPU memory). */
const MAX_TILES = 12;

interface TileSpec {
  key: string;
  region: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Renders a PDF page on the GPU. Pages that fit in one texture draw as a
 * single whole-page quad; zoomed-in pages split into device-pixel tiles
 * culled to `visibleRect` so vector text stays sharp at any zoom without
 * exceeding GPU texture or memory limits.
 */
export function PdfTiledPage(props: {
  index: number;
  /** Page size in PDF points. */
  pageWidth: number;
  pageHeight: number;
  /** Ideal raster scale in pixels per PDF point (already zoom-adjusted). */
  scale: number;
  /** Visible portion of the page in normalized `0..1` coordinates. */
  visibleRect?: NormRect | null;
  paper: string;
  ink: string;
  interactive?: boolean;
}) {
  const plan = computed(() => {
    const pw = Math.max(1, props.pageWidth);
    const ph = Math.max(1, props.pageHeight);
    let scale = Math.max(0.5, Math.min(8, props.scale));
    const build = (s: number) => {
      const fw = Math.max(1, Math.ceil(pw * s));
      const fh = Math.max(1, Math.ceil(ph * s));
      const cols = Math.ceil(fw / TILE);
      const rows = Math.ceil(fh / TILE);
      const v = props.visibleRect ?? { x: 0, y: 0, width: 1, height: 1 };
      const tiles: TileSpec[] = [];
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const tx = col * TILE;
          const ty = row * TILE;
          const tw = Math.min(TILE, fw - tx);
          const th = Math.min(TILE, fh - ty);
          const nx = tx / fw;
          const ny = ty / fh;
          const nw = tw / fw;
          const nh = th / fh;
          if (nx + nw < v.x || nx > v.x + v.width || ny + nh < v.y || ny > v.y + v.height) continue;
          // Overlap interior tile edges slightly: fractional percentage sizes
          // otherwise round apart and leave a 1px seam between tiles.
          const overlapX = col + 1 < cols ? 0.2 : 0;
          const overlapY = row + 1 < rows ? 0.2 : 0;
          tiles.push({
            key: `${col}:${row}`,
            region: `${tx},${ty},${tw},${th}`,
            left: nx * 100,
            top: ny * 100,
            width: nw * 100 + overlapX,
            height: nh * 100 + overlapY,
          });
        }
      }
      return { scale: s, fw, fh, tiles };
    };
    let result = build(scale);
    // Step the scale down until the visible tile count fits the budget.
    while (result.tiles.length > MAX_TILES && scale > 0.5) {
      scale = Math.max(0.5, Math.round((scale / 1.5) * 2) / 2);
      result = build(scale);
    }
    return result;
  });

  return (
    <View class="relative size-full overflow-hidden">
      <Each of={plan().tiles} key={(t) => t.key}>
        {(tile) => (
          <View
            style={{
              position: "absolute",
              left: `${tile().left}%`,
              top: `${tile().top}%`,
              width: `${tile().width}%`,
              height: `${tile().height}%`,
            }}
          >
            <GpuPage
              index={props.index}
              mode="pdf"
              scale={plan().scale}
              region={tile().region}
              paper={props.paper}
              ink={props.ink}
              interactive={props.interactive}
              class="size-full"
            />
          </View>
        )}
      </Each>
    </View>
  );
}
