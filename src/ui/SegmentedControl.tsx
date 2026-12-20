import { Text } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { motion } from "./tokens";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

/** Single-choice segmented control built on `nsh/base`'s `ToggleGroup`. */
export function SegmentedControl<T extends string>(props: {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  accessibilityLabel: string;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      axis="horizontal"
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      class="flex-row items-center gap-0.5 self-start rounded-(--radius) border border-border bg-secondary p-0.5"
    >
      <Each of={props.options} key={(o) => o.value}>
        {(option) => {
          const active = () => props.value === option().value;
          return (
            <Toggle
              pressed={active()}
              accessibilityLabel={option().label}
              onChange={({ pressed }) => {
                if (pressed) props.onChange(option().value);
              }}
              class={`h-6 items-center justify-center rounded-[6px] px-2.5 ${
                active() ? "bg-background shadow-sm" : "hover:bg-accent/60"
              } disabled:opacity-40`}
              style={{
                transitionProperty: "background-color",
                transitionDuration: motion.press,
                transitionTimingFunction: "ease-out",
              }}
            >
              <Text class={`text-xs ${active() ? "font-medium text-foreground" : "text-muted-foreground"}`}>
                {option().label}
              </Text>
            </Toggle>
          );
        }}
      </Each>
    </ToggleGroup>
  );
}
