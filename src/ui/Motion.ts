// Shared motion primitives: native-style opacity fades for mounting and
// presence. Entrances never translate or scale — chrome appears in place.

import { createMotion, LayoutAnimation, type Motion, type MotionSpec } from "nsh";
import { motion } from "./tokens";

/**
 * Style (`{ opacity }`) that fades the owning view in when it mounts; spread
 * it last into `style`. Honors the system's reduced-motion setting
 * automatically.
 */
export function enterMotion(options?: { duration?: number }): Motion["style"] {
  const spec: MotionSpec = {
    keyframes: { opacity: [0, 1] },
    duration: options?.duration ?? motion.overlay,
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
