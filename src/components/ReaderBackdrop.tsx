import { Image, View } from "nsh";
import { useReader } from "../reader";
import { activeReaderTheme } from "../readerTheme";
import { preferences } from "../store";
import { curves, motion } from "../ui/tokens";

/** Backdrop behind the reader viewport: the resolved reader theme's paper
 * color across comics, PDFs and EPUBs, with an optional blurred, dimmed copy
 * of the current page for image comics. */
export function ReaderBackdrop() {
  const r = useReader();
  const paper = () => {
    const p = preferences();
    return activeReaderTheme(p.readerTheme, p.colorScheme).paper;
  };
  const fillPath = () => {
    if (r.isEpub() || !preferences().blurredBackground) return "";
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
        backgroundColor: paper(),
        transitionProperty: "background-color",
        transitionDuration: motion.backdrop,
        transitionTimingFunction: curves.standard,
      }}
      class="overflow-hidden"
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
