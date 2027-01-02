import {
  effect,
  type InputRef,
  type JSX,
  keymap,
  type KeyboardType,
  type StyleProp,
  Text,
  token,
  View,
  type ViewStyle,
} from "nsh";
import { Dialog as BaseDialog, Input } from "nsh/base";
import { Icon } from "./Icon";
import { type IconName, sizes } from "./tokens";

/** App dialog built on `nsh/base`'s `Dialog`. */
export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  icon?: IconName;
  description?: string;
  /** Dialog width in points (default 360). */
  width?: number;
  children: JSX.Element;
  footer: JSX.Element;
}) {
  // Window keymaps run before the native modal's Escape handling, so bind
  // Escape while open to keep the topmost dialog closable from any focus.
  effect(() => {
    if (!props.open) return;
    keymap.bind({ escape: () => props.onOpenChange(false) }, { when: "always", overFocused: true });
  });

  return (
    <BaseDialog
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      animation="fade"
      backdropClass="bg-transparent"
      class={`m-auto max-w-full gap-4 rounded-(--radius) border border-border bg-popover p-5 shadow-lg ${
        props.width ? "" : "w-[360px]"
      }`}
      style={props.width ? { width: props.width } : undefined}
    >
      <View class="gap-1">
        <View class="flex-row items-center gap-2">
          {props.icon ? <Icon name={props.icon} size={sizes.iconMd} tint={token("muted-foreground")} /> : null}
          <Text role="header" class="text-sm font-semibold text-popover-foreground">
            {props.title}
          </Text>
        </View>
        <If when={props.description}>
          <Text class="text-xs text-muted-foreground">{props.description}</Text>
        </If>
      </View>
      {props.children}
      <View class="flex-row justify-end gap-2">{props.footer}</View>
    </BaseDialog>
  );
}

/** Single-line labeled input built on `nsh/base`'s `Input`. */
export function Field(props: {
  label: string;
  /** Controlled text; omit to use `defaultValue` (uncontrolled). */
  value?: string;
  defaultValue?: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  error?: string | null;
  placeholder?: string;
  masked?: boolean;
  autoFocus?: boolean;
  keyboardType?: KeyboardType;
  ref?: (input: InputRef) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View class="gap-1.5" style={props.style}>
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <Input
        ref={props.ref}
        value={props.value}
        defaultValue={props.defaultValue}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        accessibilityLabel={props.label}
        accessibilityState={{ invalid: !!props.error }}
        placeholder={props.placeholder}
        masked={props.masked}
        autoFocus={props.autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={props.keyboardType ?? "number-pad"}
        returnKeyType="go"
        class={`h-8 rounded-(--radius) border px-2.5 text-sm text-foreground ${
          props.error ? "border-destructive" : "border-input focus-visible:border-ring"
        }`}
      />
      <If when={props.error}>
        <Text class="text-xs text-destructive">{props.error}</Text>
      </If>
    </View>
  );
}
