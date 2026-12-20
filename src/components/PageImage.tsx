import { Image, resource, signal, Text, View } from "nsh";
import { motion } from "../ui/tokens";
import {
  currentBook,
  knownPagePath,
  pageSizes,
  recordPageLoaded,
  reloadEpoch,
} from "../store";

/** Loads one comic page through the native cache and draws it into its box.
 * The box is expected to have the page's aspect *after* `rotation`. */
export function PageImage(props: {
  index: number;
  fit?: "contain" | "cover" | "fill";
  fade?: boolean;
  /** Clockwise rotation in degrees: 0, 90, 180 or 270. */
  rotation?: number;
  class?: string;
}) {
  const box = signal({ width: 0, height: 0 });
  const rotation = () => (((props.rotation ?? 0) % 360) + 360) % 360;
  const quarterTurn = () => rotation() % 180 !== 0;

  const page = resource(
    () => {
      const book = currentBook();
      return book ? { book, index: props.index, epoch: reloadEpoch() } : null;
    },
    async ({ book, index }, { signal: abort }) => {
      const cached = knownPagePath(index);
      if (cached) {
        const size = pageSizes()[index];
        return { path: cached, width: size?.width ?? 0, height: size?.height ?? 0 };
      }
      const loaded = await book.loadPage(index);
      if (!abort.aborted) {
        recordPageLoaded(index, loaded.path, loaded.width, loaded.height);
      }
      return loaded;
    },
  );

  const image = (loaded: { path: string }) => (
    <Image
      src={loaded.path}
      accessibilityLabel={`Page ${props.index + 1}`}
      fadeDuration={props.fade === false ? 0 : motion.page}
      onLoad={({ size }) => recordPageLoaded(props.index, loaded.path, size.width, size.height)}
      style={{
        width: "100%",
        height: "100%",
        objectFit: props.fit ?? "contain",
        transform: rotation() === 180 ? [{ rotate: "180deg" }] : undefined,
      }}
    />
  );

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
      <If when={page()} else={<PagePlaceholder error={page.error() ? String(page.error()) : null} />}>
        {(loaded) =>
          quarterTurn() ? (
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
                {image(loaded())}
              </View>
            </If>
          ) : (
            image(loaded())
          )
        }
      </If>
    </View>
  );
}

function PagePlaceholder(props: { error: string | null }) {
  return (
    <View class="flex-1 items-center justify-center p-4">
      <If when={props.error}>
        <Text class="text-xs text-destructive">{props.error}</Text>
      </If>
    </View>
  );
}
