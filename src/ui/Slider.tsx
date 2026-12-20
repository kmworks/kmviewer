import { Slider as BaseSlider, type SliderValue } from "nsh/base";

/** App slider built on `nsh/base`'s `Slider`, with all parts styled from tokens. */
export function Slider(props: {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  accessibilityLabel: string;
  /** `reader` for the dark floating HUD, `surface` for dialogs and popovers. */
  tone?: "reader" | "surface";
  onChange: (value: number) => void;
  onChangeEnd?: (value: number) => void;
  class?: string;
}) {
  const single = (v: SliderValue) => (Array.isArray(v) ? v[0] : v);
  const surface = () => props.tone === "surface";
  return (
    <BaseSlider
      value={props.value}
      min={props.min}
      max={props.max}
      step={props.step ?? 1}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      onChange={({ value }) => props.onChange(single(value))}
      onChangeEnd={({ value }) => props.onChangeEnd?.(single(value))}
      class={`justify-center ${props.class ?? ""}`}
      trackClass="h-6 justify-center"
      indicatorClass={`h-1 rounded-full ${surface() ? "bg-secondary" : "bg-reader-track"}`}
      rangeClass="rounded-full bg-primary"
      thumbClass={`size-3.5 rounded-full ${surface() ? "border border-border bg-foreground" : "bg-reader-foreground"} shadow-sm hover:scale-110 active:scale-125 data-dragging:scale-125 focus-visible:ring-2 focus-visible:ring-ring transition-transform duration-100 motion-reduce:transition-none`}
    />
  );
}
