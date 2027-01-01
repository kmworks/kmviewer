import { computed, effect, resource, View } from "nsh";
import type { MediaRect, TextBlock } from "kmviewer-native";
import { useReader } from "../reader";
import { type NormRect, rotateNormRect } from "../text";
import { curves, motion } from "../ui/tokens";

const EMPTY: TextBlock[] = [];

/** Draws Live Text selection and Find highlights over one page box. Pointer
 * gestures stay with the viewport, which hit-tests the registered blocks. */
export function PageTextLayer(props: { index: number; rotation: number; band?: MediaRect | null }) {
  const r = useReader();
  /** Maps a page-space rect into the stream band's box when one is shown. */
  const place = (rect: NormRect): NormRect => {
    const b = props.band;
    if (!b || b.width <= 0 || b.height <= 0) return rect;
    return {
      x: (rect.x - b.x) / b.width,
      y: (rect.y - b.y) / b.height,
      width: rect.width / b.width,
      height: rect.height / b.height,
    };
  };
  const enabled = () => r.ocrEnabled();
  const blocksRes = resource(
    () => (enabled() ? { book: r.currentBook(), index: props.index, epoch: r.reloadEpoch() } : null),
    async ({ book, index }) => (book ? r.loadPageText(book, index) : EMPTY),
  );
  const blocks = () => (enabled() ? (blocksRes() ?? EMPTY) : EMPTY);

  effect(() => {
    if (!enabled()) return;
    const list = blocks();
    if (list.length === 0) return;
    const page = props.index;
    r.registerMountedText(page, list);
    return () => r.unregisterMountedText(page);
  });

  const query = () => r.findQuery().toLowerCase();

  /** Union box of `chars[from..to)` rotated into display space. */
  const spanRect = (block: TextBlock, from: number, to: number) => {
    const slice = block.chars.slice(from, to);
    if (slice.length === 0) return rotateNormRect(block, props.rotation);
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    for (const c of slice) {
      const rc = rotateNormRect(c, props.rotation);
      x0 = Math.min(x0, rc.x);
      y0 = Math.min(y0, rc.y);
      x1 = Math.max(x1, rc.x + rc.width);
      y1 = Math.max(y1, rc.y + rc.height);
    }
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  };

  const overlays = computed(() => {
    const q = query();
    const sel = r.textSelection();
    const active = sel && sel.page === props.index ? sel : null;
    const selectedSet = new Set(active?.indices ?? []);
    const out: { key: string; rect: ReturnType<typeof rotateNormRect>; kind: "selected" | "match" }[] = [];
    blocks().forEach((b, i) => {
      const selected = selectedSet.has(i);
      const match = q.length > 0 && b.text.toLowerCase().includes(q);
      if (selected) {
        const span = active?.spans[i];
        out.push({
          key: `s${i}`,
          rect: place(span ? spanRect(b, span[0], span[1]) : rotateNormRect(b, props.rotation)),
          kind: "selected",
        });
      } else if (match) {
        out.push({ key: `m${i}`, rect: place(rotateNormRect(b, props.rotation)), kind: "match" });
      }
    });
    return out;
  });

  const marquee = () => {
    const m = r.textMarquee();
    return m && m.page === props.index ? m.rect : null;
  };

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}>
      <Each of={overlays()} key={(o) => o.key}>
        {(o) => (
          <View
            testID={o().kind === "selected" ? "text-selection-highlight" : "text-find-highlight"}
            style={{
              position: "absolute",
              left: `${o().rect.x * 100}%`,
              top: `${o().rect.y * 100}%`,
              width: `${o().rect.width * 100}%`,
              height: `${o().rect.height * 100}%`,
              transitionProperty: "background-color",
              transitionDuration: motion.press,
              transitionTimingFunction: curves.standard,
            }}
            class={`rounded-[2px] ${o().kind === "selected" ? "bg-primary/35" : "bg-reader-highlight/45"}`}
          />
        )}
      </Each>
      <If when={marquee()}>
        {(r) => (
          <View
            style={{
              position: "absolute",
              left: `${r().x * 100}%`,
              top: `${r().y * 100}%`,
              width: `${r().width * 100}%`,
              height: `${r().height * 100}%`,
            }}
            class="border border-primary bg-primary/20"
          />
        )}
      </If>
    </View>
  );
}
