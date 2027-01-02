import { Text, token, View } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import { Icon } from "./Icon";
import { curves, type IconName, sizes } from "./tokens";

/** Labeled switch row built on `nsh/base`'s `Switch`, styled from tokens. */
export function SwitchRow(props: {
  label: string;
  description?: string;
  icon?: IconName;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <View class="flex-row items-center justify-between gap-4 py-1">
      <View class="min-w-0 flex-1 flex-row items-start gap-2.5">
        {props.icon ? (
          <View class="pt-px">
            <Icon name={props.icon} size={sizes.iconSm} tint={token("muted-foreground")} />
          </View>
        ) : null}
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-xs font-medium text-foreground">{props.label}</Text>
          <If when={props.description}>
            <Text class="text-[11px] text-muted-foreground">{props.description}</Text>
          </If>
        </View>
      </View>
      <BaseSwitch
        checked={props.checked}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        accessibilityHint={props.description}
        onChange={({ checked }) => props.onChange(checked)}
        trackClass="h-5 w-9 justify-center rounded-full border border-border bg-input px-0.5 checked:border-primary checked:bg-primary disabled:opacity-40"
        trackStyle={{
          transitionProperty: "background-color, border-color",
          transitionDuration: 140,
          transitionTimingFunction: curves.standard,
        }}
        thumbClass="group size-4 rounded-full bg-background shadow-sm checked:translate-x-4 checked:bg-primary-foreground active:scale-x-110"
        thumbStyle={{
          transitionProperty: "transform, background-color",
          transitionTimingFunction: "spring(520, 32)",
        }}
      />
    </View>
  );
}
