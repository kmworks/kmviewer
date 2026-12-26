import { Image, resource, signal, Text, token, View } from "nsh";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { motion } from "../ui/tokens";

/** Loads one comic page through the native cache and draws it into its box.
 * The box is expected to have the page's aspect *after* `rotation`. */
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
  class?: string;
}) {
  const r = useReader();
  const box = signal({ width: 0, height: 0 });
  const rotation = () => (((props.rotation ?? 0) % 360) + 360) % 360;
  const quarterTurn = () => rotation() % 180 !== 0;

  const page = resource(
    () => {
      const book = r.currentBook();
      return book ? { book, index: props.index, epoch: r.reloadEpoch() } : null;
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
      <If
        when={cached() ?? page()}
        else={
          <PagePlaceholder
            error={page.error() ? String(page.error()) : null}
            onRetry={props.interactive ? () => page.refetch() : undefined}
          />
        }
      >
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
                {image(loaded)}
              </View>
            </If>
          ) : (
            image(loaded)
          )
        }
      </If>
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
