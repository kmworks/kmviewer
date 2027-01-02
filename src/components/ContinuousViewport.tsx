import { computed, effect, Scroll, type ScrollRef, signal, untracked, View } from "nsh";
import type { PressEvent } from "nsh";
import { DOUBLE_CLICK_ZOOM, useReader } from "../reader";
import { activeReaderTheme } from "../readerTheme";
import { preferences } from "../store";
import { rotatedAspect } from "../spread";
import { useReaderTopInset } from "../ui/WindowDragStrip";
import { PageBadge } from "./PageBadge";
import { PageImage } from "./PageImage";
import { PageTextLayer } from "./PageTextLayer";

const DEFAULT_ASPECT = 2 / 3;
const OVERSCAN_VIEWPORTS = 2.5;

/** Vertical continuous scroll reader: native zoomable scroll view with
 * windowed page rendering, configurable column width and page gap for wide
 * desktop windows. */
export function ContinuousViewport() {
  const r = useReader();
  const topInset = useReaderTopInset();
  let scrollRef: ScrollRef | undefined;
  const viewport = signal({ width: 0, height: 0 });
  const scrollY = signal(0);
  const zoomScale = signal(1);
  let lastHandledRequest = untracked(r.scrollRequest);
  let programmaticUntil = 0;

  const columnWidth = () => {
    const vw = viewport().width;
    if (vw <= 0) return 0;
    const pct = Math.min(100, Math.max(50, preferences().webtoonPageWidth));
    return Math.round(vw * (pct / 100));
  };

  // EPUB pages show only their text band, laid edge to edge like mareader's
  // stream, so the book reads as one column with no blank page margins.
  const bandFor = (page: number) => {
    if (!r.isEpub() || r.settings().rotation !== 0) return null;
    const band = r.epubBands()[page];
    return band && band.width > 0 && band.height > 0 ? band : null;
  };
  const pageGap = () => (r.isEpub() ? 0 : Math.max(0, preferences().webtoonPageGap));

  const metrics = computed(() => {
    const pages = r.visiblePages();
    const width = columnWidth();
    const gap = pageGap();
    const sizes = r.pageSizes();
    const rotation = r.settings().rotation;
    const bands = r.epubBands();
    const count = pages.length;
    const offsets = new Array<number>(count);
    const heights = new Array<number>(count);
    let y = 0;
    for (let i = 0; i < count; i++) {
      const page = pages[i];
      const band = bandFor(page);
      const size = sizes[page];
      // Fit the whole card to `width` (so stream type matches paged type),
      // then show only the band's slice of it.
      const h =
        band && size && size.width > 0 && size.height > 0
          ? width * ((size.height * band.height) / size.width)
          : width > 0
            ? width / rotatedAspect(size, rotation, DEFAULT_ASPECT)
            : 0;
      offsets[i] = y;
      heights[i] = h;
      y += h + (i + 1 < count ? gap : 0);
    }
    void bands;
    const posOf = new Map<number, number>();
    pages.forEach((p, i) => posOf.set(p, i));
    return { pages, posOf, count, offsets, heights, total: y };
  });

  const visibleRange = computed(() => {
    const m = metrics();
    const vh = viewport().height;
    const y = scrollY();
    if (m.count === 0 || vh <= 0) return { first: 0, last: -1, topPad: 0, bottomPad: 0 };
    const lo = y - vh * OVERSCAN_VIEWPORTS;
    const hi = y + vh * (1 + OVERSCAN_VIEWPORTS);
    let first = 0;
    while (first < m.count - 1 && m.offsets[first] + m.heights[first] < lo) first++;
    let last = first;
    while (last < m.count - 1 && m.offsets[last] <= hi) last++;
    const topPad = m.offsets[first];
    const bottomPad = Math.max(0, m.total - (m.offsets[last] + m.heights[last]));
    return { first, last, topPad, bottomPad };
  });

  const visibleIndices = computed(() => {
    const { first, last } = visibleRange();
    const pages = metrics().pages;
    const out: number[] = [];
    for (let i = first; i <= last; i++) out.push(pages[i]);
    return out;
  });

  // Jump to the requested page when the store issues a scroll request (slider,
  // keyboard step, or initial open).
  effect(() => {
    const req = r.scrollRequest();
    const m = metrics();
    if (m.count === 0 || m.total <= 0) return;
    if (req === lastHandledRequest && untracked(scrollY) > 0) return;
    lastHandledRequest = req;
    const page = untracked(r.currentPage);
    const pos = Math.max(0, m.pages.indexOf(page));
    const target = m.offsets[pos] ?? 0;
    programmaticUntil = Date.now() + 150;
    scrollRef?.scrollTo({ y: target, animated: false });
  });

  const pageAtOffset = (y: number, vh: number): number => {
    const m = untracked(metrics);
    if (m.count === 0) return 0;
    const probe = Math.max(0, y + vh * 0.25);
    let lo = 0;
    let hi = m.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (m.offsets[mid] <= probe) lo = mid;
      else hi = mid - 1;
    }
    return m.pages[lo];
  };

  const onPress = (e: PressEvent) => {
    if (e.clickCount < 2) return;
    if (!untracked(preferences).doubleClickZoom || untracked(r.isEpub)) return;
    const next = untracked(zoomScale) > 1.05 ? 1 : DOUBLE_CLICK_ZOOM;
    scrollRef?.zoomTo({ scale: next, x: e.position.x, y: e.position.y, animated: true });
  };

  const readerTheme = () => {
    const p = preferences();
    return activeReaderTheme(p.readerTheme, p.colorScheme);
  };
  const multiply = () => !r.isEpub() && readerTheme().multiply;
  const showShadow = () => preferences().showPageShadow && !r.isEpub() && columnWidth() < viewport().width;

  return (
    <View
      testID="reader-continuous"
      class="bg-transparent"
      style={{ position: "absolute", top: topInset(), left: 0, right: 0, bottom: 0 }}
      onLayout={(e) => {
        const { width, height } = e.bounds.size;
        viewport.set({ width, height });
      }}
      onPress={onPress}
    >
      <Scroll
        ref={(ref) => (scrollRef = ref)}
        class="flex-1"
        minimumZoomScale={1}
        maximumZoomScale={r.isEpub() ? 1 : 4}
        centerContent={true}
        scrollEventThrottle={32}
        contentStyle={{ alignItems: "center" }}
        onScroll={(e) => {
          zoomScale.set(e.zoomScale);
          scrollY.set(e.offset.y / Math.max(0.01, e.zoomScale));
          if (Date.now() < programmaticUntil) return;
          const page = pageAtOffset(
            e.offset.y / Math.max(0.01, e.zoomScale),
            e.size.height / Math.max(0.01, e.zoomScale),
          );
          r.setPageFromScroll(page);
        }}
      >
        <View style={{ width: columnWidth() || "100%", height: visibleRange().topPad }} />
        <Each of={visibleIndices()} key={(i) => i}>
          {(index) => {
            const pos = () => metrics().posOf.get(index()) ?? 0;
            const isLast = () => pos() >= metrics().count - 1;
            const band = () => bandFor(index());
            const rowWidth = () => {
              const w = columnWidth();
              const b = band();
              return w > 0 && b ? Math.round(w * b.width) : w || "100%";
            };
            return (
              <View
                style={{
                  position: "relative",
                  width: rowWidth(),
                  height: Math.max(1, metrics().heights[pos()] ?? 1),
                  marginBottom: isLast() ? 0 : pageGap(),
                  backgroundColor: multiply() ? readerTheme().paper : undefined,
                }}
                class={showShadow() ? "shadow-md" : ""}
              >
                <PageImage
                  index={index()}
                  rotation={r.settings().rotation}
                  fit="contain"
                  fade={false}
                  interactive={true}
                  multiply={multiply()}
                  displayHeight={metrics().heights[pos()] ?? 0}
                  zoom={zoomScale()}
                  band={bandFor(index())}
                  class="size-full"
                />
                <PageTextLayer index={index()} rotation={r.settings().rotation} band={bandFor(index())} />
                <If when={preferences().showPageNumber && !r.isEpub()}>
                  <PageBadge
                    page={index() + 1}
                    side={r.settings().direction === "rtl" ? "left" : "right"}
                  />
                </If>
              </View>
            );
          }}
        </Each>
        <View style={{ width: columnWidth() || "100%", height: visibleRange().bottomPad }} />
      </Scroll>
    </View>
  );
}
