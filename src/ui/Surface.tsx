import { type JSX, View } from "nsh";
import { curves, motion } from "./tokens";

/** Shared Liquid Glass material for floating reader chrome. Untinted so it
 * follows the system appearance like Apple Books (light frosted glass in light
 * mode, smoked glass in dark mode); `popover/45` + blur is the fallback where
 * glass is unavailable. */
const glassStyle = {
  borderCurve: "continuous" as const,
  glassEffect: "regular" as const,
  backdropFilter: "blur(20px)",
};

/** Interactive variant for standalone glass buttons: swells and highlights
 * under the pointer on macOS 27+ / iOS 26+, plain glass elsewhere. */
const interactiveGlassStyle = {
  ...glassStyle,
  glassEffect: "regular interactive" as const,
};

/** Floating pill surface for reader HUD bars. */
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
        ...glassStyle,
        opacity: props.visible ? 1 : 0,
        transform: [{ translateY: offset() }],
        transitionProperty: "opacity, transform",
        transitionDuration: motion.hud,
        transitionTimingFunction: curves.out,
        pointerEvents: props.visible ? "auto" : "none",
        borderRadius: 9999,
      }}
      class={`flex-row items-center gap-1 border border-border/60 bg-popover/45 shadow-lg ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

/** Standalone glass button surface: tall vertical capsule for edge paging,
 * circle for the bookmark button. */
export function HudGlassButton(props: {
  visible: boolean;
  /** Slide-in direction when hidden. */
  from: "left" | "right" | "top";
  children: JSX.Element;
  class?: string;
  testID?: string;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const hiddenTransform = () => {
    if (props.from === "left") return [{ translateX: -8 }];
    if (props.from === "right") return [{ translateX: 8 }];
    return [{ translateY: -8 }];
  };
  return (
    <View
      testID={props.testID}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      style={{
        ...interactiveGlassStyle,
        opacity: props.visible ? 1 : 0,
        transform: props.visible ? [] : hiddenTransform(),
        transitionProperty: "opacity, transform",
        transitionDuration: motion.hud,
        transitionTimingFunction: curves.out,
        pointerEvents: props.visible ? "auto" : "none",
        borderRadius: 9999,
      }}
      class={`items-center justify-center border border-border/60 bg-popover/45 shadow-lg ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}
