import { Image, pixelRatio, resource, signal, Text, token, View } from "nsh";
import type { MediaRect } from "kmviewer-native";
import { useReader } from "../reader";
import { activeReaderTheme } from "../readerTheme";
import { preferences } from "../store";
import type { NormRect } from "../text";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { motion } from "../ui/tokens";
import { GpuPage } from "./GpuPage";
import { PdfTiledPage } from "./PdfTiledPage";

/** Largest single-texture raster side for EPUB pages (matches Rust). */
const MAX_RASTER_SIDE = 4096;

/** Loads one page for display: image comics through NSH's native `<Image>`
 * cache, EPUB and PDF pages through the GPU page renderer. The box is
 * expected to have the page's aspect *after* `rotation`. */
export function PageImage(props: {
  index: number;
  fit?: "contain" | "cover" | "fill";
  fade?: boolean;
  /** Clockwise rotation in degrees: 0, 90, 180 or 270. */
  rotation?: number;
  /** Shows a Retry button on load failure (main reading viewports). */
  interactive?: boolean;
  /** Multiply-blend the page onto warm paper backgrounds (sepia). */
  multiply?: boolean;
  /** Unzoomed displayed height in points, used to pick a crisp GPU raster scale. */
  displayHeight?: number;
  /** Current zoom factor applied to the page box. */
  zoom?: number;
  /** Visible portion of the page (`0..1`), used to cull PDF tiles while zoomed. */
  visibleRect?: NormRect | null;
  /** EPUB stream band (`0..1`) to render instead of the whole card. */
  band?: MediaRect | null;
  class?: string;
}) {
  const r = useReader();
  const box = signal({ width: 0, height: 0 });
  const rotation = () => (((props.rotation ?? 0) % 360) + 360) % 360;
  const quarterTurn = () => rotation() % 180 !== 0;
  const gpuKind = () => r.bookInfo()?.gpuKind ?? "";
  const isGpu = () => gpuKind() === "epub" || gpuKind() === "pdf";

  // Round up to half-steps so small zoom changes reuse the cached raster and
  // text is never softer than the screen. PDFs tile, so they scale past the
  // single-texture limit.
  const gpuScale = () => {
    const size = r.pageSizes()[props.index];
    const longest = Math.max(size?.width ?? 0, size?.height ?? 0, 1);
    const cap =
      gpuKind() === "pdf" ? 8 : Math.max(0.5, Math.min(6, MAX_RASTER_SIDE / longest));
    if (!props.displayHeight || !size || size.height <= 0) return Math.min(1, cap);
    // A stream band shows only part of the card, so scale against the full card.
    const fullHeight = props.band && props.band.height > 0 ? props.displayHeight / props.band.height : props.displayHeight;
    const target = (fullHeight * (props.zoom ?? r.zoom()) * Math.max(1, pixelRatio())) / size.height;
    return Math.max(0.5, Math.min(cap, Math.ceil(target * 2) / 2));
  };

  /** Device-pixel raster region for an EPUB stream band (`""` = whole card). */
  const gpuRegion = () => {
    const band = props.band;
    const size = r.pageSizes()[props.index];
    if (!band || !size || size.width <= 0 || size.height <= 0) return "";
    const s = gpuScale();
    const fw = size.width * s;
    const fh = size.height * s;
    const x = Math.max(0, Math.round(band.x * fw));
    const y = Math.max(0, Math.round(band.y * fh));
    const w = Math.max(1, Math.min(Math.round(band.width * fw), Math.ceil(fw) - x));
    const h = Math.max(1, Math.min(Math.round(band.height * fh), Math.ceil(fh) - y));
    return `${x},${y},${w},${h}`;
  };

  const gpuColors = () => {
    const p = preferences();
    const theme = activeReaderTheme(p.readerTheme, p.colorScheme);
    // PDFs on the default light theme keep their original black-on-white inks.
    if (gpuKind() === "pdf" && theme.choice === "default" && !theme.isDark) {
      return { paper: theme.paper, ink: token("reader-canvas-black") };
    }
    return { paper: theme.paper, ink: theme.ink };
  };

  const page = resource(
    () => {
      const book = r.currentBook();
      if (!book || isGpu()) return null;
      return { book, index: props.index, epoch: r.reloadEpoch() };
    },
    async ({ book, index }, { signal: abort }) => {
      const cached = r.knownPagePath(index);
      if (cached) {
        const size = r.pageSizes()[index];
        return { path: cached, width: size?.width ?? 0, height: size?.height ?? 0 };
      }
      const loaded = await book.loadPage(index);
      if (!abort.aborted) {
        r.recordPageLoaded(index, loaded.path, loaded.width, loaded.height);
      }
      return loaded;
    },
  );

  // Already-extracted pages (current and warmed neighbors) resolve
  // synchronously so a deck slot swapping pages never flashes a placeholder.
  const cached = () => {
    void r.reloadEpoch();
    const path = r.knownPagePath(props.index);
    if (!path) return null;
    const size = r.pageSizes()[props.index];
    return { path, width: size?.width ?? 0, height: size?.height ?? 0 };
  };

  // Take the accessor (not its value) so `src` updates when a page reloads in place.
  const image = (loaded: () => { path: string }) => (
    <Image
      src={loaded().path}
      accessibilityLabel={`Page ${props.index + 1}`}
      fadeDuration={props.fade === false ? 0 : motion.page}
      onLoad={({ size }) => r.recordPageLoaded(props.index, loaded().path, size.width, size.height)}
      style={{
        width: "100%",
        height: "100%",
        objectFit: props.fit ?? "contain",
        mixBlendMode: props.multiply ? "multiply" : undefined,
        transform: rotation() === 180 ? [{ rotate: "180deg" }] : undefined,
      }}
    />
  );

  const content = () => {
    if (gpuKind() === "pdf") {
      const colors = gpuColors();
      const size = r.pageSizes()[props.index];
      return (
        <PdfTiledPage
          index={props.index}
          pageWidth={size?.width ?? 612}
          pageHeight={size?.height ?? 792}
          scale={gpuScale()}
          visibleRect={props.visibleRect ?? null}
          paper={colors.paper}
          ink={colors.ink}
          interactive={props.interactive}
        />
      );
    }
    if (isGpu()) {
      const colors = gpuColors();
      return (
        <GpuPage
          index={props.index}
          mode="epub"
          scale={gpuScale()}
          region={gpuRegion()}
          paper={colors.paper}
          ink={colors.ink}
          interactive={props.interactive}
          class="size-full"
        />
      );
    }
    return (
      <If
        when={cached() ?? page()}
        else={
          <PagePlaceholder
            error={page.error() ? String(page.error()) : null}
            onRetry={props.interactive ? () => page.refetch() : undefined}
          />
        }
      >
        {(loaded) => image(loaded)}
      </If>
    );
  };

  return (
    <View
      class={`items-center justify-center overflow-hidden ${props.class ?? ""}`}
      onLayout={(e) => {
        if (!quarterTurn()) return;
        const { width, height } = e.bounds.size;
        const cur = box();
        if (cur.width !== width || cur.height !== height) box.set({ width, height });
      }}
    >
      {quarterTurn() ? (
        <If when={box().width > 0 && box().height > 0}>
          <View
            style={{
              position: "absolute",
              width: box().height,
              height: box().width,
              left: (box().width - box().height) / 2,
              top: (box().height - box().width) / 2,
              transform: [{ rotate: `${rotation()}deg` }],
            }}
          >
            {content()}
          </View>
        </If>
      ) : (
        content()
      )}
    </View>
  );
}

function PagePlaceholder(props: { error: string | null; onRetry?: () => void }) {
  return (
    <View class="flex-1 items-center justify-center gap-3 p-4">
      {props.error ? (
        <>
          <Text class="text-center text-xs text-destructive">{props.error}</Text>
          <If when={props.onRetry}>
            <Button label="Retry" variant="hud" size="sm" onPress={() => props.onRetry?.()} />
          </If>
        </>
      ) : (
        <View style={{ opacity: 0.25 }}>
          <Icon name="bookOpen" size={24} tint={token("reader-muted")} />
        </View>
      )}
    </View>
  );
}
