import { type JSX, signal, Text, View } from "nsh";
import type { AppPreferences, BackgroundStyle, FitMode, LayoutMode, ReadingDirection } from "kmviewer-native";
import { EPUB_THEMES, epubFontLabel, epubThemeView } from "../epub";
import { useReader } from "../reader";
import { defaultSettings, preferences, updateDefaultSettings, updatePreferences } from "../store";
import { Button, IconButton } from "../ui/Button";
import { SegmentedControl, type SegmentOption } from "../ui/SegmentedControl";
import { Slider } from "../ui/Slider";
import { SwitchRow } from "../ui/Switch";
import { FontPickerDialog } from "./FontPickerDialog";

const DIRECTIONS: readonly SegmentOption<ReadingDirection>[] = [
  { value: "rtl", label: "Right to Left" },
  { value: "ltr", label: "Left to Right" },
];

const LAYOUTS: readonly SegmentOption<LayoutMode>[] = [
  { value: "single", label: "Single" },
  { value: "double", label: "Double" },
  { value: "continuous", label: "Scroll" },
];

const FITS: readonly SegmentOption<FitMode>[] = [
  { value: "page", label: "Page" },
  { value: "width", label: "Width" },
  { value: "height", label: "Height" },
  { value: "original", label: "Original" },
];

const BACKGROUNDS: readonly SegmentOption<BackgroundStyle>[] = [
  { value: "dark", label: "Dark" },
  { value: "black", label: "Black" },
  { value: "gray", label: "Gray" },
  { value: "blurred", label: "Blurred" },
];

const FLOWS: readonly SegmentOption<"paged" | "scroll">[] = [
  { value: "paged", label: "Paged" },
  { value: "scroll", label: "Scroll" },
];

const COLUMNS: readonly SegmentOption<"single" | "double">[] = [
  { value: "single", label: "Single" },
  { value: "double", label: "Double" },
];

const ALIGNS: readonly SegmentOption<"auto" | "left" | "justify">[] = [
  { value: "auto", label: "Auto" },
  { value: "left", label: "Left" },
  { value: "justify", label: "Justify" },
];

/** Compact labeled row shared by the Display popover and Settings. */
export function SettingRow(props: { label: string; children: JSX.Element }) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      {props.children}
    </View>
  );
}

export function SettingSection(props: { title: string; children: JSX.Element }) {
  return (
    <View class="gap-2.5">
      <Text role="header" accessibilityLevel={3} class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

/** Layout, direction, fit and backdrop controls for comics and PDFs. */
export function ComicDisplayControls(props: { scope: "book" | "defaults" }) {
  const r = useReader();
  const isBook = () => props.scope === "book";
  const current = () => (isBook() ? r.settings() : defaultSettings());
  const update = (patch: Parameters<typeof updateDefaultSettings>[0]) =>
    isBook() ? r.updateSettings(patch) : updateDefaultSettings(patch);
  const prefs = () => preferences();
  const rotation = () => ((r.settings().rotation % 360) + 360) % 360;

  return (
    <View class="gap-3.5">
      <SettingRow label="Layout">
        <SegmentedControl
          accessibilityLabel="Layout"
          value={current().layout}
          options={LAYOUTS}
          onChange={(layout) => update({ layout })}
        />
      </SettingRow>
      <SettingRow label="Direction">
        <SegmentedControl
          accessibilityLabel="Reading direction"
          value={current().direction}
          options={DIRECTIONS}
          onChange={(direction) => update({ direction })}
        />
      </SettingRow>
      <SettingRow label="Fit">
        <SegmentedControl
          accessibilityLabel="Fit mode"
          value={current().fit}
          options={FITS}
          onChange={(fit) => update({ fit })}
        />
      </SettingRow>
      <SwitchRow
        label="Cover stands alone"
        description={isBook() ? undefined : "Show the first page by itself in Double Page mode."}
        checked={current().coverAlone}
        disabled={current().layout !== "double"}
        onChange={(coverAlone) => update({ coverAlone })}
      />
      <If when={isBook()}>
        <SettingRow label={`Rotation${rotation() ? ` · ${rotation()}°` : ""}`}>
          <View class="flex-row items-center gap-1.5">
            <Button label="Left" icon="rotateCcw" variant="secondary" size="sm" onPress={r.rotateLeft} />
            <Button label="Reset" variant="ghost" size="sm" disabled={rotation() === 0} onPress={r.resetRotation} />
            <Button label="Right" icon="rotateCw" variant="secondary" size="sm" onPress={r.rotateRight} />
          </View>
        </SettingRow>
      </If>
      <SettingRow label="Background">
        <SegmentedControl
          accessibilityLabel="Reader background"
          value={prefs().backgroundStyle}
          options={BACKGROUNDS}
          onChange={(backgroundStyle) => updatePreferences({ backgroundStyle })}
        />
      </SettingRow>
    </View>
  );
}

function Stepper(props: {
  label: string;
  value: string;
  onDecrease: () => void;
  onIncrease: () => void;
  decreaseDisabled?: boolean;
  increaseDisabled?: boolean;
  onReset?: () => void;
}) {
  return (
    <View class="flex-row items-center justify-between gap-2">
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <View class="flex-row items-center gap-1 rounded-full border border-border bg-secondary p-0.5">
        <IconButton icon="minus" label={`Decrease ${props.label.toLowerCase()}`} variant="ghost" disabled={props.decreaseDisabled} onPress={props.onDecrease} class="size-6" />
        <View
          role={props.onReset ? "button" : undefined}
          accessibilityLabel={props.onReset ? `Reset ${props.label.toLowerCase()}` : undefined}
          onPress={props.onReset}
          class="min-w-[56px] items-center px-1"
        >
          <Text class="text-xs text-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {props.value}
          </Text>
        </View>
        <IconButton icon="plus" label={`Increase ${props.label.toLowerCase()}`} variant="ghost" disabled={props.increaseDisabled} onPress={props.onIncrease} class="size-6" />
      </View>
    </View>
  );
}

/** Typography and theme controls for text EPUBs (shared by HUD popover and Settings). */
export function EpubDisplayControls() {
  const r = useReader();
  const prefs = () => preferences();
  const bookLayout = () => (r.isEpub() ? r.settings().layout : null);
  const layout = (): LayoutMode => bookLayout() ?? defaultSettings().layout;
  const setLayout = (mode: LayoutMode) =>
    bookLayout() !== null ? r.updateSettings({ layout: mode }) : updateDefaultSettings({ layout: mode });
  const set = (patch: Partial<AppPreferences>) => updatePreferences(patch);
  const fontPickerOpen = signal(false);
  const quickFonts: readonly SegmentOption<string>[] = [
    { value: "", label: "Publisher" },
    { value: "serif", label: "Literata" },
    { value: "sans", label: "Inter" },
  ];
  const isQuick = () => quickFonts.some((f) => f.value === prefs().epubFontFamily);
  const size = () => Math.round(prefs().epubFontSize * 100);
  const lineHeight = () => prefs().epubLineHeight;

  return (
    <View class="gap-3.5">
      <SettingRow label="Theme">
        <View class="flex-row gap-2">
          <Each of={EPUB_THEMES} key={(t) => t.id}>
            {(t) => {
              const active = () => prefs().epubTheme === t().id;
              const view = () => epubThemeView(t().id);
              return (
                <View
                  role="button"
                  accessibilityLabel={`${t().label} theme`}
                  accessibilityState={{ selected: active() }}
                  onPress={() => set({ epubTheme: t().id })}
                  style={{ backgroundColor: view().backdrop, borderCurve: "continuous" }}
                  class={`flex-1 items-center gap-0.5 rounded-(--radius) border-2 py-1.5 ${
                    active() ? "border-primary" : "border-border"
                  }`}
                >
                  <Text class="text-sm font-semibold" style={{ color: view().ink }}>
                    Aa
                  </Text>
                  <Text class="text-[10px]" style={{ color: view().ink }}>
                    {t().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </SettingRow>
      <SettingRow label="Flow">
        <SegmentedControl
          accessibilityLabel="Reading flow"
          value={layout() === "continuous" ? "scroll" : "paged"}
          options={FLOWS}
          onChange={(flow) => setLayout(flow === "scroll" ? "continuous" : "single")}
        />
      </SettingRow>
      <SettingRow label="Pages per view">
        <SegmentedControl
          accessibilityLabel="Pages per view"
          disabled={layout() === "continuous"}
          value={layout() === "double" ? "double" : "single"}
          options={COLUMNS}
          onChange={(mode) => setLayout(mode)}
        />
      </SettingRow>
      <Stepper
        label="Font size"
        value={`${size()}%`}
        decreaseDisabled={size() <= 70}
        increaseDisabled={size() >= 200}
        onDecrease={() => set({ epubFontSize: Math.max(0.7, Math.round((prefs().epubFontSize - 0.1) * 10) / 10) })}
        onIncrease={() => set({ epubFontSize: Math.min(2.0, Math.round((prefs().epubFontSize + 0.1) * 10) / 10) })}
        onReset={size() !== 100 ? () => set({ epubFontSize: 1 }) : undefined}
      />
      <Stepper
        label="Line height"
        value={lineHeight() <= 0 ? "Default" : lineHeight().toFixed(1)}
        decreaseDisabled={lineHeight() > 0 && lineHeight() <= 1.2}
        increaseDisabled={lineHeight() >= 2.2}
        onDecrease={() => {
          const next = lineHeight() <= 0 ? 1.6 : Math.max(1.2, Math.round((lineHeight() - 0.1) * 10) / 10);
          set({ epubLineHeight: next });
        }}
        onIncrease={() => {
          const next = lineHeight() <= 0 ? 1.6 : Math.min(2.2, Math.round((lineHeight() + 0.1) * 10) / 10);
          set({ epubLineHeight: next });
        }}
        onReset={lineHeight() > 0 ? () => set({ epubLineHeight: 0 }) : undefined}
      />
      <SettingRow label={`Margins · ${Math.round(prefs().epubPageMargins)} pt`}>
        <Slider
          tone="surface"
          min={8}
          max={64}
          step={4}
          value={prefs().epubPageMargins}
          accessibilityLabel="Page margins"
          onChange={(epubPageMargins) => set({ epubPageMargins })}
        />
      </SettingRow>
      <SettingRow label="Font">
        <View class="flex-row flex-wrap items-center gap-1.5">
          <SegmentedControl
            accessibilityLabel="Font family"
            value={isQuick() ? prefs().epubFontFamily : ""}
            options={quickFonts}
            onChange={(epubFontFamily) => set({ epubFontFamily })}
          />
          <Button
            label={isQuick() ? "More…" : epubFontLabel(prefs().epubFontFamily)}
            variant={isQuick() ? "secondary" : "primary"}
            size="sm"
            onPress={() => fontPickerOpen.set(true)}
          />
        </View>
      </SettingRow>
      <SettingRow label="Alignment">
        <SegmentedControl
          accessibilityLabel="Text alignment"
          value={prefs().epubTextAlign as "auto" | "left" | "justify"}
          options={ALIGNS}
          onChange={(epubTextAlign) => set({ epubTextAlign })}
        />
      </SettingRow>
      <FontPickerDialog open={fontPickerOpen()} onOpenChange={fontPickerOpen.set} />
    </View>
  );
}
