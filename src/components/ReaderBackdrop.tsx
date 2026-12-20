import { Image, View } from "nsh";
import { useReader } from "../reader";
import { preferences } from "../store";

/** Backdrop behind the reader viewport: solid theme token, pure black, gray,
 * or a blurred, dimmed fill of the current page ("blurred page edges"). */
export function ReaderBackdrop() {
  const r = useReader();
  const style = () => preferences().backgroundStyle;
  const fillPath = () => {
    if (style() !== "blurred") return "";
    const spread = r.currentSpread();
    const index = spread?.pages[0] ?? 0;
    return r.knownPagePath(index) ?? "";
  };
  const canvasClass = () => {
    switch (style()) {
      case "black":
        return "bg-reader-canvas-black";
      case "gray":
        return "bg-reader-canvas-gray";
      default:
        return "bg-reader-canvas";
    }
  };

  return (
    <View
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
      class={`overflow-hidden ${canvasClass()}`}
    >
      <If when={fillPath()}>
        {(src) => (
          <Image
            src={src()}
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
