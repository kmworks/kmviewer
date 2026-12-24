import { computed, effect, Scroll, type ScrollRef, signal, untracked, View } from "nsh";
import type { PressEvent } from "nsh";
import { DOUBLE_CLICK_ZOOM, useReader } from "../reader";
import { preferences } from "../store";
import { rotatedAspect } from "../spread";
import { PageImage } from "./PageImage";
import { PageTextLayer } from "./PageTextLayer";

const DEFAULT_ASPECT = 2 / 3;
const OVERSCAN_VIEWPORTS = 2.5;

/** Vertical continuous scroll reader: native zoomable scroll view with
 * windowed page rendering, configurable column width and page gap for wide
 * desktop windows. */
export function ContinuousViewport(props: { onToggleHud: () => void }) {
  const r = useReader();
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

  const pageGap = () => Math.max(0, preferences().webtoonPageGap);

  const metrics = computed(() => {
    const pages = r.visiblePages();
    const width = columnWidth();
    const gap = pageGap();
    const sizes = r.pageSizes();
    const rotation = r.settings().rotation;
    const count = pages.length;
    const offsets = new Array<number>(count);
    const heights = new Array<number>(count);
    let y = 0;
    for (let i = 0; i < count; i++) {
      const aspect = rotatedAspect(sizes[pages[i]], rotation, DEFAULT_ASPECT);
      const h = width > 0 ? width / aspect : 0;
      offsets[i] = y;
      heights[i] = h;
      y += h + (i + 1 < count ? gap : 0);
    }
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
    if (e.clickCount >= 2) {
      if (!untracked(preferences).doubleClickZoom) return;
      const next = untracked(zoomScale) > 1.05 ? 1 : DOUBLE_CLICK_ZOOM;
      scrollRef?.zoomTo({ scale: next, x: e.position.x, y: e.position.y, animated: true });
      return;
    }
    props.onToggleHud();
  };

  const multiply = () => !r.isEpub() && preferences().backgroundStyle === "sepia";
  const showShadow = () => preferences().showPageShadow && !r.isEpub() && columnWidth() < viewport().width;

  return (
    <View
      testID="reader-continuous"
      class="flex-1 bg-transparent"
      onLayout={(e) => {
        const { width, height } = e.bounds.size;
        viewport.set({ width, height });
        if (r.isEpub() && width > 0 && height > 0) {
          const pct = Math.min(100, Math.max(50, preferences().webtoonPageWidth));
          r.scheduleEpubRetypeset({ width: Math.round(width * (pct / 100)), height });
        }
      }}
      onPress={onPress}
    >
      <Scroll
        ref={(ref) => (scrollRef = ref)}
        class="flex-1"
        minimumZoomScale={1}
        maximumZoomScale={4}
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
            return (
              <View
                style={{
                  width: columnWidth() || "100%",
                  height: Math.max(1, metrics().heights[pos()] ?? 1),
                  marginBottom: isLast() ? 0 : pageGap(),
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
                  class="size-full"
                />
                <PageTextLayer index={index()} rotation={r.settings().rotation} />
              </View>
            );
          }}
        </Each>
        <View style={{ width: columnWidth() || "100%", height: visibleRange().bottomPad }} />
      </Scroll>
    </View>
  );
}
