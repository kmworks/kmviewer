import { signal, Scroll, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import { Comic } from "kmviewer-native";
import { BUILTIN_FONTS, epubFontLabel, systemFontId } from "../epub";
import { preferences, updatePreferences } from "../store";
import { Icon } from "../ui/Icon";
import { Dialog } from "../ui/Dialog";
import { curves, motion, sizes } from "../ui/tokens";

/** Font picker for text EPUBs: bundled faces plus installed system families. */
export function FontPickerDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const query = signal("");
  const families = Comic.epubFontFamilies();
  const current = () => preferences().epubFontFamily;
  const filtered = () => {
    const q = query().trim().toLowerCase();
    return q ? families.filter((f) => f.toLowerCase().includes(q)) : families;
  };

  const choose = (id: string) => {
    updatePreferences({ epubFontFamily: id });
    props.onOpenChange(false);
  };

  const row = (id: string, label: string, hint?: string) => {
    const active = () => current() === id;
    return (
      <View
        role="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: active() }}
        onPress={() => choose(id)}
        style={{
          transitionProperty: "background-color",
          transitionDuration: motion.press,
          transitionTimingFunction: curves.standard,
        }}
        class={`flex-row items-center justify-between gap-3 rounded-(--radius) px-3 py-2 ${
          active() ? "bg-accent" : "hover:bg-accent/60"
        }`}
      >
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-xs font-medium text-foreground">{label}</Text>
          <If when={hint}>
            <Text class="text-[11px] text-muted-foreground">{hint}</Text>
          </If>
        </View>
        <If when={active()}>
          <Icon name="check" size={sizes.iconSm} tint={token("primary")} />
        </If>
      </View>
    );
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="EPUB Font"
      icon="type"
      description={`Current: ${epubFontLabel(current())}`}
      width={400}
      footer={<View />}
    >
      <View class="gap-2.5">
        <Input
          defaultValue=""
          onChange={({ value }) => query.set(value)}
          placeholder="Filter installed fonts…"
          accessibilityLabel="Filter fonts"
          class="h-8 rounded-(--radius) border border-input px-2.5 text-xs text-foreground focus-visible:border-ring"
        />
        <View class="gap-0.5">
          {BUILTIN_FONTS.map((f) => row(f.id, f.label, f.hint))}
        </View>
        <Text class="pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Installed fonts
        </Text>
        <Scroll style={{ maxHeight: 240 }} contentStyle={{ gap: 2 }}>
          <Each of={filtered().slice(0, 200)} key={(f) => f}>
            {(family) => row(systemFontId(family()), family())}
          </Each>
        </Scroll>
      </View>
    </Dialog>
  );
}
