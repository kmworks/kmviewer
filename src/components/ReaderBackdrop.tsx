import { Image, View } from "nsh";
import type { BackgroundStyle } from "kmviewer-native";
import { epubThemeView } from "../epub";
import { useReader } from "../reader";
import { preferences } from "../store";
import { curves, motion } from "../ui/tokens";

/** Semantic canvas background class for a comic backdrop style. */
export function readerCanvasClass(style: BackgroundStyle): string {
  switch (style) {
    case "black":
      return "bg-reader-canvas-black";
    case "gray":
      return "bg-reader-canvas-gray";
    case "white":
      return "bg-reader-canvas-white";
    case "sepia":
      return "bg-reader-canvas-sepia";
    case "blurred":
      return "bg-transparent";
    default:
      return "bg-reader-canvas";
  }
}

/** Backdrop behind the reader viewport: solid theme token (dark, black, gray,
 * white, sepia), a blurred dimmed fill of the current page, or EPUB paper. */
export function ReaderBackdrop() {
  const r = useReader();
  const style = () => preferences().backgroundStyle;
  const fillPath = () => {
    if (style() !== "blurred" || r.isEpub()) return "";
    const spread = r.currentSpread();
    const index = spread?.pages[0] ?? 0;
    return r.knownPagePath(index) ?? "";
  };

  return (
    <View
      testID="reader-backdrop"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        pointerEvents: "none",
        backgroundColor: r.isEpub() ? epubThemeView(preferences().epubTheme).backdrop : undefined,
        transitionProperty: "background-color",
        transitionDuration: motion.backdrop,
        transitionTimingFunction: curves.standard,
      }}
      class={`overflow-hidden ${r.isEpub() ? "" : readerCanvasClass(style())}`}
    >
      <If when={fillPath()}>
        {(src) => (
          <Image
            src={src()}
            fadeDuration={motion.backdrop}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              transform: [{ scale: 1.2 }],
              filter: "blur(48px) brightness(0.45) saturate(1.2)",
            }}
          />
        )}
      </If>
    </View>
  );
}
