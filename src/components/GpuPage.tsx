import { gpuView, resource, shadersAvailable, signal, Text, token, View } from "nsh";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

interface RasterPageProps {
  sourceId: number;
  generation: number;
  page: number;
  scale: number;
  region: string;
  mode: string;
  paper: string;
  ink: string;
  inkContrast: number;
  pictures: string;
  retry: number;
}

interface RasterPageEvents {
  status: { state: string; width: number; height: number };
}

const RasterPage = gpuView<RasterPageProps, RasterPageEvents>("kmviewer/raster-page", {
  props: ["sourceId", "generation", "page", "scale", "region", "mode", "paper", "ink", "inkContrast", "pictures", "retry"],
  events: ["status"],
});

/**
 * One EPUB or PDF page rasterized in Rust and themed live on the GPU. There is
 * no bitmap fallback: machines without a GPU get a clear unavailable state.
 */
export function GpuPage(props: {
  index: number;
  mode: "epub" | "pdf";
  /** Pixels per layout unit (EPUB) or PDF point. */
  scale: number;
  /** Optional device-pixel `"x,y,w,h"` tile region (`""` renders the whole page). */
  region?: string;
  paper: string;
  ink: string;
  /** 0.1–1 body ink strength (EPUB). */
  inkContrast?: number;
  /** Shows a Retry button when rasterization fails. */
  interactive?: boolean;
  class?: string;
}) {
  const r = useReader();
  const status = signal("loading");
  const retryNonce = signal(0);

  // Picture and colour-emoji boxes the shader keeps untoned so greyscale art
  // is never inverted by dark themes.
  const media = resource(
    () => {
      const book = r.currentBook();
      if (!book || props.mode !== "epub") return null;
      return { book, index: props.index, generation: r.epubGeneration() };
    },
    async ({ book, index }) => book.epubPageMedia(index),
  );
  const pictures = () => {
    const list = media();
    if (!list || list.length === 0) return "";
    return JSON.stringify(list.map((m) => [m.x, m.y, m.width, m.height]));
  };

  if (!shadersAvailable()) {
    return (
      <View testID="gpu-unavailable" class={`items-center justify-center gap-2 p-6 ${props.class ?? ""}`}>
        <Icon name="info" size={24} tint={token("reader-muted")} />
        <Text class="text-center text-xs text-reader-muted">GPU rendering is required to display this book.</Text>
      </View>
    );
  }

  const sourceId = () => r.bookInfo()?.gpuSourceId ?? 0;
  const failed = () => status() === "error";

  return (
    <View class={`overflow-hidden ${props.class ?? ""}`}>
      <RasterPage
        sourceId={sourceId()}
        generation={r.epubGeneration()}
        page={props.index}
        scale={props.scale}
        region={props.region ?? ""}
        mode={props.mode}
        paper={props.paper}
        ink={props.ink}
        inkContrast={props.inkContrast ?? 1}
        pictures={pictures()}
        retry={retryNonce()}
        onStatus={(e) => status.set(e.state)}
        style={{ width: "100%", height: "100%" }}
      />
      <If when={failed()}>
        <View
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          class="items-center justify-center gap-3 p-4"
        >
          <Text class="text-center text-xs text-destructive">{`Could not render page ${props.index + 1}`}</Text>
          <If when={props.interactive}>
            <Button
              label="Retry"
              variant="hud"
              size="sm"
              onPress={() => {
                status.set("loading");
                retryNonce.update((n) => n + 1);
              }}
            />
          </If>
        </View>
      </If>
    </View>
  );
}
