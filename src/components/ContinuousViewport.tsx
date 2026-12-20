import { computed, effect, Scroll, type ScrollRef, signal, untracked, View } from "nsh";
import { useReader } from "../reader";
import { rotatedAspect } from "../spread";
import { PageImage } from "./PageImage";
import { PageTextLayer } from "./PageTextLayer";

const DEFAULT_ASPECT = 2 / 3;
const OVERSCAN_VIEWPORTS = 2.5;

/** Vertical continuous (webtoon) reader: native zoomable scroll view with
 * windowed page rendering driven by header-probed aspect ratios. */
export function ContinuousViewport(props: { onToggleHud: () => void }) {
  const r = useReader();
  let scrollRef: ScrollRef | undefined;
  const viewport = signal({ width: 0, height: 0 });
  const scrollY = signal(0);
  let lastHandledRequest = untracked(r.scrollRequest);
  let programmaticUntil = 0;

  const metrics = computed(() => {
    const pages = r.visiblePages();
    const width = viewport().width;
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
      y += h;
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

  return (
    <View
      class="flex-1 bg-transparent"
      onLayout={(e) => {
        const { width, height } = e.bounds.size;
        viewport.set({ width, height });
        if (r.isEpub() && width > 0 && height > 0) r.scheduleEpubRetypeset({ width, height });
      }}
      onPress={() => props.onToggleHud()}
    >
      <Scroll
        ref={(r) => (scrollRef = r)}
        class="flex-1"
        minimumZoomScale={1}
        maximumZoomScale={4}
        centerContent={true}
        scrollEventThrottle={32}
        onScroll={(e) => {
          scrollY.set(e.offset.y / Math.max(0.01, e.zoomScale));
          if (Date.now() < programmaticUntil) return;
          const page = pageAtOffset(e.offset.y / Math.max(0.01, e.zoomScale), e.size.height / Math.max(0.01, e.zoomScale));
          r.setPageFromScroll(page);
        }}
      >
        <View style={{ width: viewport().width || "100%", height: visibleRange().topPad }} />
        <Each of={visibleIndices()} key={(i) => i}>
          {(index) => (
            <View
              style={{
                width: viewport().width || "100%",
                height: Math.max(1, metrics().heights[metrics().posOf.get(index()) ?? 0] ?? 1),
              }}
            >
              <PageImage index={index()} rotation={r.settings().rotation} fit="contain" fade={false} interactive={true} class="size-full" />
              <PageTextLayer index={index()} rotation={r.settings().rotation} />
            </View>
          )}
        </Each>
        <View style={{ width: viewport().width || "100%", height: visibleRange().bottomPad }} />
      </Scroll>
    </View>
  );
}
