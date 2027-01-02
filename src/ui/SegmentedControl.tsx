import { Text, token } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Icon";
import { curves, type IconName, motion } from "./tokens";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  /** Optional leading Lucide icon shown beside the label. */
  icon?: IconName;
  /** Accessible name when `label` alone is ambiguous in context (defaults to `label`). */
  accessibilityLabel?: string;
}

/** Single-choice segmented control built on `nsh/base`'s `ToggleGroup`. */
export function SegmentedControl<T extends string>(props: {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  accessibilityLabel: string;
  disabled?: boolean;
  /** Stretch to the container width with equal-width segments. */
  fullWidth?: boolean;
  /** Allow segments to wrap onto multiple rows (for 4+ options in narrow panels). */
  wrap?: boolean;
}) {
  const full = () => props.fullWidth === true;
  const wrap = () => props.wrap === true;
  return (
    <ToggleGroup
      axis="horizontal"
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      class={`${wrap() ? "flex-row flex-wrap" : "flex-row"} items-center gap-0.5 ${
        full() ? "self-stretch" : "self-start"
      } rounded-(--radius) border border-border bg-secondary p-0.5`}
    >
      <Each of={props.options} key={(o) => o.value}>
        {(option) => {
          const active = () => props.value === option().value;
          return (
            <Toggle
              pressed={active()}
              accessibilityLabel={option().accessibilityLabel ?? option().label}
              onChange={({ pressed }) => {
                if (pressed) props.onChange(option().value);
              }}
              class={`h-6 flex-row items-center justify-center gap-1.5 rounded-[6px] px-2 active:scale-[0.97] ${full() ? "flex-1" : ""} ${
                active() ? "bg-background shadow-sm" : "hover:bg-accent/60"
              } disabled:opacity-40`}
              style={{
                transitionProperty: "background-color, transform",
                transitionDuration: motion.press,
                transitionTimingFunction: curves.standard,
              }}
            >
              {option().icon ? (
                <Icon
                  name={option().icon!}
                  size={13}
                  tint={token(active() ? "foreground" : "muted-foreground")}
                />
              ) : null}
              <Text
                class={`text-xs ${active() ? "font-medium text-foreground" : "text-muted-foreground"}`}
                style={{
                  transitionProperty: "color",
                  transitionDuration: motion.press,
                  transitionTimingFunction: curves.standard,
                }}
              >
                {option().label}
              </Text>
            </Toggle>
          );
        }}
      </Each>
    </ToggleGroup>
  );
}
