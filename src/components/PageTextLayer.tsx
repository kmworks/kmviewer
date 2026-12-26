import { computed, effect, resource, View } from "nsh";
import type { TextBlock } from "kmviewer-native";
import { useReader } from "../reader";
import { rotateNormRect } from "../text";
import { curves, motion } from "../ui/tokens";

const EMPTY: TextBlock[] = [];

/** Draws Live Text selection and Find highlights over one page box. Pointer
 * gestures stay with the viewport, which hit-tests the registered blocks. */
export function PageTextLayer(props: { index: number; rotation: number }) {
  const r = useReader();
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
  const selectedSet = computed(() => {
    const sel = r.textSelection();
    return sel && sel.page === props.index ? new Set(sel.indices) : new Set<number>();
  });

  const overlays = computed(() => {
    const q = query();
    const sel = selectedSet();
    const out: { key: number; rect: ReturnType<typeof rotateNormRect>; kind: "selected" | "match" }[] = [];
    blocks().forEach((b, i) => {
      const selected = sel.has(i);
      const match = q.length > 0 && b.text.toLowerCase().includes(q);
      if (selected || match) {
        out.push({ key: i, rect: rotateNormRect(b, props.rotation), kind: selected ? "selected" : "match" });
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
