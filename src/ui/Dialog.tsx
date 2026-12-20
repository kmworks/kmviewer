import { type InputRef, type JSX, Text, View } from "nsh";
import { Dialog as BaseDialog, Input } from "nsh/base";

/** App dialog built on `nsh/base`'s `Dialog`. */
export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: JSX.Element;
  footer: JSX.Element;
}) {
  return (
    <BaseDialog
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      animation="fade"
      backdropClass="bg-transparent"
      class="m-auto w-[360px] max-w-full gap-4 rounded-(--radius) border border-border bg-popover p-5 shadow-lg"
    >
      <View class="gap-1">
        <Text role="header" class="text-sm font-semibold text-popover-foreground">
          {props.title}
        </Text>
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
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  error?: string | null;
  placeholder?: string;
  ref?: (input: InputRef) => void;
}) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <Input
        ref={props.ref}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        accessibilityLabel={props.label}
        accessibilityState={{ invalid: !!props.error }}
        placeholder={props.placeholder}
        keyboardType="number-pad"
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
