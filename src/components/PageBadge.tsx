import { Text, View } from "nsh";

/** Quiet page number badge pinned to a page's bottom outer corner: the window's
 * bottom corners stay free of chrome even when a page fills the window. */
export function PageBadge(props: { page: number; side: "left" | "right"; testID?: string }) {
  return (
    <View
      testID={props.testID}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        padding: 12,
        flexDirection: "row",
        alignItems: "flex-end",
        justifyContent: props.side === "left" ? "flex-start" : "flex-end",
        pointerEvents: "none",
      }}
    >
      <View class="h-[22px] min-w-[28px] items-center justify-center rounded-[6px] bg-reader-canvas-black/60 px-1.5">
        <Text class="text-[11px] font-semibold text-reader-canvas-white" style={{ fontVariant: ["tabular-nums"] }}>
          {props.page}
        </Text>
      </View>
    </View>
  );
}
