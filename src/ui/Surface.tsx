import { type JSX, token, View } from "nsh";
import { curves, motion } from "./tokens";

/** Floating pill surface for reader HUD bars: Liquid Glass where available,
 * translucent dark material elsewhere. */
export function HudPill(props: {
  visible: boolean;
  edge: "top" | "bottom";
  children: JSX.Element;
  class?: string;
  testID?: string;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const offset = () => (props.visible ? 0 : props.edge === "top" ? -8 : 8);
  return (
    <View
      testID={props.testID}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      style={{
        opacity: props.visible ? 1 : 0,
        transform: [{ translateY: offset() }],
        transitionProperty: "opacity, transform",
        transitionDuration: motion.hud,
        transitionTimingFunction: curves.out,
        pointerEvents: props.visible ? "auto" : "none",
        borderRadius: 9999,
        borderCurve: "continuous",
        glassEffect: "regular",
        glassTintColor: token("reader-hud"),
        backdropFilter: "blur(20px)",
      }}
      class={`flex-row items-center gap-1 border border-reader-hud-border bg-reader-hud/85 shadow-lg ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}
