import { Animated, type CompositeAnimation, cleanup, createAnimatedValue, effect, signal } from "nsh";
import { Progress as BaseProgress } from "nsh/base";
import { motion } from "./tokens";

/** Share of the track occupied by the indeterminate sliding pill. */
const INDETERMINATE_SHARE = 0.36;

/** Linear progress bar built on `nsh/base`'s `Progress`, styled from tokens.
 * Determinate values (`0..1`) glide the fill; `null` sweeps a short pill
 * across the track until the extent is known. */
export function ProgressBar(props: {
  /** Completion in `0..1`, or `null` while indeterminate. */
  value: number | null;
  accessibilityLabel: string;
  /** `surface` for cards and Welcome, `reader` for floating popovers over pages. */
  tone?: "surface" | "reader";
  testID?: string;
  class?: string;
}) {
  const slide = createAnimatedValue(0);
  const trackWidth = signal(0);
  let sweep: CompositeAnimation | null = null;

  effect(() => {
    const width = trackWidth();
    const indeterminate = props.value === null;
    sweep?.stop();
    sweep = null;
    if (!indeterminate || width <= 0) return;
    slide.set(0);
    sweep = Animated.loop(
      Animated.timing(slide, { toValue: 1, duration: motion.indeterminate, easing: "easeInOut" }),
      { resetBeforeIteration: true },
    );
    void sweep.start();
  });

  cleanup(() => {
    sweep?.stop();
    sweep = null;
  });

  const percent = () => {
    const v = props.value;
    return v === null ? undefined : Math.round(Math.min(1, Math.max(0, v)) * 1000) / 10;
  };
  const reader = () => props.tone === "reader";

  return (
    <BaseProgress
      testID={props.testID}
      value={percent()}
      indeterminate={props.value === null}
      accessibilityLabel={props.accessibilityLabel}
      onLayout={(e) => {
        const w = e.bounds.size.width;
        if (w > 0 && w !== trackWidth()) trackWidth.set(w);
      }}
      class={`w-full ${props.class ?? ""}`}
      trackClass={`h-1.5 w-full overflow-hidden rounded-full ${reader() ? "bg-reader-track/40" : "bg-muted"}`}
      indicatorClass={`h-full rounded-full bg-primary ${props.value === null ? "w-[36%]" : ""}`}
      indicatorStyle={
        props.value === null
          ? {
              transform: [
                {
                  translateX: slide.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-trackWidth() * INDETERMINATE_SHARE, trackWidth()],
                  }),
                },
              ],
            }
          : undefined
      }
    />
  );
}
