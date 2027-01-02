import { Text, token } from "nsh";import { Button as BaseButton, Tooltip } from "nsh/base";
import { Icon } from "./Icon";
import { curves, type IconName, motion, sizes } from "./tokens";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "hud" | "hudActive";
export type ButtonSize = "sm" | "md";

const containerClasses: Record<ButtonVariant, string> = {
  primary:
    "flex-row items-center justify-center gap-1.5 rounded-(--radius) bg-primary hover:opacity-90 active:opacity-80 disabled:opacity-40",
  secondary:
    "flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-border bg-secondary hover:bg-accent active:opacity-80 disabled:opacity-40",
  ghost:
    "flex-row items-center justify-center gap-1.5 rounded-(--radius) hover:bg-accent active:opacity-80 disabled:opacity-40",
  // Capsule highlights match the fully rounded glass pills they sit inside,
  // and follow the app's color scheme like the glass itself.
  hud:
    "flex-row items-center justify-center gap-1.5 rounded-full hover:bg-accent active:bg-accent/80 disabled:opacity-40",
  hudActive:
    "flex-row items-center justify-center gap-1.5 rounded-full bg-primary hover:opacity-90 active:opacity-80 disabled:opacity-40",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "h-7 px-2.5",
  md: "h-8 px-3",
};

const transition = {
  borderCurve: "continuous" as const,
  transitionProperty: "opacity, background-color",
  transitionDuration: motion.press,
  transitionTimingFunction: curves.standard,
};

function labelClass(variant: ButtonVariant): string {
  switch (variant) {
    case "primary":
    case "hudActive":
      return "text-xs font-medium text-primary-foreground";
    case "hud":
      return "text-xs font-medium text-popover-foreground";
    default:
      return "text-xs font-medium text-foreground";
  }
}

function iconTint(variant: ButtonVariant): string {
  switch (variant) {
    case "primary":
    case "hudActive":
      return token("primary-foreground");
    case "hud":
      return token("popover-foreground");
    default:
      return token("foreground");
  }
}

/** App button built on `nsh/base`'s `Button`, styled from theme tokens. */
export function Button(props: {
  label: string;
  icon?: IconName;
  /** Fills the icon glyph with its tint (e.g. an active bookmark). */
  iconFilled?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  selected?: boolean;
  /** Omit when an enclosing overlay (e.g. `ActionMenu`) owns the trigger press. */
  onPress?: () => void;
  class?: string;
}) {
  const variant = () => props.variant ?? "secondary";
  const size = () => props.size ?? "md";
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.label}
      class={`${containerClasses[variant()]} ${sizeClasses[size()]} ${props.class ?? ""}`}
      style={transition}
    >
      {props.icon ? <Icon name={props.icon} size={sizes.iconSm} tint={iconTint(variant())} filled={props.iconFilled} /> : null}
      <Text class={labelClass(variant())}>{props.label}</Text>
    </BaseButton>
  );
}

/** Icon-only button with an accessible name and desktop tooltip. */
export function IconButton(props: {
  icon: IconName;
  /** Fills the icon glyph with its tint (e.g. an active bookmark). */
  iconFilled?: boolean;
  label: string;
  variant?: ButtonVariant;
  iconSize?: number;
  /** Overrides the default 28×28 hit box (e.g. taller edge paging chevrons). */
  boxClass?: string;
  tooltipPlacement?: "top" | "bottom";
  /** Suppresses the tooltip while an attached popover or menu is open. */
  tooltipDisabled?: boolean;
  disabled?: boolean;
  selected?: boolean;
  /** Omit when an enclosing overlay (e.g. `ActionMenu`) owns the trigger press. */
  onPress?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  class?: string;
}) {
  const variant = () => props.variant ?? "hud";
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.label}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      tooltip={
        props.tooltipDisabled ? undefined : (
          <Tooltip
            placement={props.tooltipPlacement ?? "top"}
            offset={6}
            class="rounded-(--radius) border border-border bg-popover px-2 py-1 shadow-md"
          >
            <Text class="text-xs text-popover-foreground">{props.label}</Text>
          </Tooltip>
        )
      }
      class={`${props.boxClass ?? "size-7"} items-center justify-center ${containerClasses[variant()]} ${props.class ?? ""}`}
      style={transition}
    >
      <Icon name={props.icon} size={props.iconSize ?? sizes.iconSm} tint={iconTint(variant())} filled={props.iconFilled} />
    </BaseButton>
  );
}
