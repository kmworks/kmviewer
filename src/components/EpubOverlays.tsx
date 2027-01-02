import { Image, Overlay, resource, Text, View } from "nsh";
import { titleBar } from "nsh/desktop";
import { activeReaderTheme } from "../readerTheme";
import { useReader } from "../reader";
import { preferences } from "../store";
import { Button, IconButton } from "../ui/Button";
import { enterMotion } from "../ui/Motion";
import { motion } from "../ui/tokens";
import { GpuPage } from "./GpuPage";

/** Longest excerpt shown in a link preview card. */
const PREVIEW_CHARS = 200;

/** Footnote bubble anchored to the mark the reader clicked, so the reading
 * position stays visible behind it. */
export function FootnoteBubble() {
  const r = useReader();
  const note = () => r.epubFootnote();

  return (
    <If when={note()}>
      {(n) => (
        <Overlay
          anchor={{ x: n().x, y: n().y }}
          placement="top"
          align="center"
          offset={10}
          margin={16}
          onPressOutside={() => r.setEpubFootnote(null)}
          onCancel={() => r.setEpubFootnote(null)}
        >
          <View
            testID="epub-footnote"
            style={enterMotion("bubble", { duration: motion.popover })}
            class="max-w-[340px] gap-2.5 rounded-(--radius) border border-border bg-popover px-4 py-3 shadow-lg"
          >
            <View class="flex-row items-start gap-2">
              <Text class="flex-1 text-xs leading-relaxed text-popover-foreground">{n().text}</Text>
              <IconButton
                icon="x"
                label="Close footnote"
                variant="ghost"
                class="size-6"
                onPress={() => r.setEpubFootnote(null)}
              />
            </View>
            <If when={n().targetPage >= 0}>
              <View class="flex-row justify-end">
                <Button
                  label={`Go to page ${n().targetPage + 1}`}
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    const target = n().targetPage;
                    r.setEpubFootnote(null);
                    r.goToPage(target);
                  }}
                />
              </View>
            </If>
          </View>
        </Overlay>
      )}
    </If>
  );
}

/** Resting on an internal link peeks at its target page: a small rendering,
 * the page number and its opening words, so a jump is chosen knowingly. */
export function LinkPreviewCard() {
  const r = useReader();
  const preview = () => r.linkPreview();
  const target = () => preview()?.targetPage ?? -1;

  const excerpt = resource(
    () => {
      const book = r.currentBook();
      const page = target();
      return book && page >= 0 ? { book, page, generation: r.epubGeneration() } : null;
    },
    async ({ book, page }) => {
      const text = await book.recognizePageText(page);
      const joined = text.blocks
        .map((b) => b.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      return joined.length > PREVIEW_CHARS ? `${joined.slice(0, PREVIEW_CHARS)}…` : joined;
    },
  );

  return (
    <If when={preview()}>
      {(p) => {
        const size = () => r.pageSizes()[p().targetPage];
        const aspect = () => {
          const s = size();
          return s && s.width > 0 && s.height > 0 ? s.height / s.width : 1.4;
        };
        const thumbH = () => Math.min(120, Math.round(84 * aspect()));
        const palette = () => {
          const p = preferences();
          return activeReaderTheme(p.readerTheme, p.colorScheme);
        };
        return (
          <Overlay anchor={{ x: p().x, y: p().y }} placement="top" align="center" offset={12} margin={16}>
            <View
              testID="link-preview"
              style={[{ pointerEvents: "none" }, enterMotion("bubble", { duration: motion.popover })]}
              class="w-[300px] flex-row gap-3 rounded-(--radius) border border-border bg-popover p-3 shadow-lg"
            >
              <View
                style={{ width: 84, height: thumbH() }}
                class="overflow-hidden rounded-[4px] border border-border"
              >
                <GpuPage
                  index={p().targetPage}
                  mode={r.isPdf() ? "pdf" : "epub"}
                  scale={0.5}
                  paper={palette().paper}
                  ink={palette().ink}
                  class="size-full"
                />
              </View>
              <View class="flex-1 gap-1">
                <Text class="text-[11px] font-semibold text-popover-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                  {`Page ${p().targetPage + 1}`}
                </Text>
                <Text class="text-[11px] leading-snug text-muted-foreground">{excerpt() ?? "…"}</Text>
              </View>
            </View>
          </Overlay>
        );
      }}
    </If>
  );
}

/** Full-window viewer for an EPUB illustration opened by clicking it. */
export function ImageViewerOverlay() {
  const r = useReader();
  const picture = () => r.imageViewer();

  return (
    <If when={picture()}>
      {(p) => (
        <Overlay onPressOutside={r.closeImageViewer} onCancel={r.closeImageViewer}>
          <View
            testID="image-viewer"
            onPress={r.closeImageViewer}
            style={[
              { position: "fixed", top: 0, left: 0, right: 0, bottom: 0, backdropFilter: "blur(20px)" },
              enterMotion("fade", { duration: motion.overlay }),
            ]}
            class="items-center justify-center bg-reader-canvas/90 p-8"
          >
            <Image src={p().path} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
            <View style={{ position: "absolute", top: 10, right: titleBar().right + 10 }}>
              <IconButton icon="x" label="Close image" variant="hud" onPress={r.closeImageViewer} />
            </View>
          </View>
        </Overlay>
      )}
    </If>
  );
}
