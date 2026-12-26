// Shared motion primitives: native mount entrances and presence fades.

import { createMotion, LayoutAnimation, type Motion, type MotionSpec } from "nsh";
import { curves, motion, popoverSpring } from "./tokens";

export type EnterPreset = "fade" | "rise" | "drop" | "popover" | "sheet" | "bubble";

const KEYFRAMES: Record<EnterPreset, MotionSpec["keyframes"]> = {
  fade: { opacity: [0, 1] },
  rise: { opacity: [0, 1], translateY: [8, 0] },
  drop: { opacity: [0, 1], translateY: [-8, 0] },
  popover: { opacity: [0, 1], translateY: [-6, 0], scale: [0.97, 1] },
  sheet: { opacity: [0, 1], scale: [0.985, 1] },
  bubble: { opacity: [0, 1], translateY: [4, 0], scale: [0.94, 1] },
};

const DURATIONS: Record<EnterPreset, number> = {
  fade: motion.overlay,
  rise: motion.toast,
  drop: motion.popover,
  popover: motion.popover,
  sheet: motion.overlay,
  bubble: motion.preview,
};

const SPRUNG: ReadonlySet<EnterPreset> = new Set(["popover", "bubble"]);

/**
 * Style (`{ opacity, transform }`) that plays a subtle native entrance when
 * the owning view mounts; spread it last into `style`. Honors the system's
 * reduced-motion setting automatically.
 */
export function enterMotion(
  preset: EnterPreset,
  options?: { duration?: number; delay?: number },
): Motion["style"] {
  const sprung = SPRUNG.has(preset);
  const spec: MotionSpec = {
    keyframes: KEYFRAMES[preset],
    ...(sprung
      ? { spring: popoverSpring }
      : { duration: options?.duration ?? DURATIONS[preset], easing: curves.outBezier }),
    delay: options?.delay ?? 0,
  };
  return createMotion({ enter: spec }).style;
}

/**
 * Animates views inserted and removed by the next commit with a soft fade
 * (and optionally frame changes), so overlays leave as gently as they arrive.
 * Call right before flipping the signal that mounts or unmounts them.
 */
export function animatePresence(options?: { enter?: number; exit?: number; update?: boolean }): void {
  const enter = options?.enter ?? motion.overlay;
  const exit = options?.exit ?? Math.round(enter * 0.75);
  LayoutAnimation.configureNext({
    duration: enter,
    create: { property: "opacity", type: "easeOut", duration: enter },
    delete: { property: "opacity", type: "easeIn", duration: exit },
    ...(options?.update ? { update: { type: "easeOut", duration: enter } } : {}),
  });
}
