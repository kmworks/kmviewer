import { type JSX, signal, Text, token, View } from "nsh";
import type {
  AppPreferences,
  FitMode,
  LayoutMode,
  PageTransitionStyle,
  PreloadProfile,
  ReadingDirection,
} from "kmviewer-native";
import { epubFontLabel } from "../epub";
import { useReader } from "../reader";
import { activeReaderTheme, COLOR_SCHEMES, READER_THEMES } from "../readerTheme";
import { defaultSettings, preferences, updateDefaultSettings, updatePreferences } from "../store";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { SegmentedControl, type SegmentOption } from "../ui/SegmentedControl";
import { Slider } from "../ui/Slider";
import { SwitchRow } from "../ui/Switch";
import { curves, type IconName, sizes } from "../ui/tokens";
import { FontPickerDialog } from "./FontPickerDialog";

const swatchTransition = {
  transitionProperty: "border-color, transform",
  transitionDuration: 140,
  transitionTimingFunction: curves.out,
} as const;

const DIRECTIONS: readonly SegmentOption<ReadingDirection>[] = [
  { value: "rtl", label: "Right to Left", icon: "chevronLeft" },
  { value: "ltr", label: "Left to Right", icon: "chevronRight" },
];

const LAYOUTS: readonly SegmentOption<LayoutMode>[] = [
  { value: "single", label: "Single", icon: "file" },
  { value: "auto", label: "Auto", icon: "sparkles" },
  { value: "double", label: "Double", icon: "columns" },
  { value: "continuous", label: "Scroll", icon: "scrollText" },
];

const FITS: readonly SegmentOption<FitMode>[] = [
  { value: "page", label: "Page", icon: "square" },
  { value: "width", label: "Width", icon: "moveHorizontal" },
  { value: "height", label: "Height", icon: "arrowUpDown" },
  { value: "original", label: "Original", icon: "image" },
];

const TRANSITIONS: readonly SegmentOption<PageTransitionStyle>[] = [
  { value: "cover", label: "Cover", accessibilityLabel: "Cover transition" },
  { value: "scroll", label: "Scroll", accessibilityLabel: "Scroll transition" },
  { value: "refresh", label: "Refresh", accessibilityLabel: "Refresh transition" },
  { value: "fade", label: "Fade", accessibilityLabel: "Fade transition" },
  { value: "none", label: "None", accessibilityLabel: "No transition" },
];

const PRELOAD_PROFILES: readonly SegmentOption<PreloadProfile>[] = [
  { value: "lowMemory", label: "Low Memory", icon: "minimize" },
  { value: "balanced", label: "Balanced", icon: "sliders" },
  { value: "fastTurns", label: "Fast Turns", icon: "zap" },
];

const FLOWS: readonly SegmentOption<"paged" | "scroll">[] = [
  { value: "paged", label: "Paged", icon: "file" },
  { value: "scroll", label: "Scroll", icon: "scrollText" },
];

const COLUMNS: readonly SegmentOption<"single" | "auto" | "double">[] = [
  { value: "single", label: "Single", icon: "file", accessibilityLabel: "Single page per view" },
  { value: "auto", label: "Auto", icon: "sparkles", accessibilityLabel: "Auto pages per view" },
  { value: "double", label: "Double", icon: "columns", accessibilityLabel: "Double page per view" },
];

const ALIGNS: readonly SegmentOption<"auto" | "left" | "justify">[] = [
  { value: "auto", label: "Auto" },
  { value: "left", label: "Left" },
  { value: "justify", label: "Justify" },
];

/** Compact labeled row shared by the Display popover and Settings. */
export function SettingRow(props: { label: string; icon?: IconName; children: JSX.Element }) {
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center gap-1.5">
        {props.icon ? <Icon name={props.icon} size={sizes.iconSm} tint={token("muted-foreground")} /> : null}
        <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      </View>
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

/** App-wide color scheme (`System | Light | Dark`). */
export function ColorSchemeControl() {
  return (
    <SegmentedControl
      accessibilityLabel="Color scheme"
      value={preferences().colorScheme}
      options={COLOR_SCHEMES}
      fullWidth={true}
      onChange={(colorScheme) => updatePreferences({ colorScheme })}
    />
  );
}

/** Unified reader theme cards shared by comics, PDFs and EPUBs. Each card
 * previews the palette for the active color scheme (light or dark). */
export function ReaderThemePicker() {
  const prefs = () => preferences();
  return (
    <View class="flex-row gap-2">
      <Each of={READER_THEMES} key={(t) => t.value}>
        {(t) => {
          const active = () => prefs().readerTheme === t().value;
          const theme = () => activeReaderTheme(t().value, prefs().colorScheme);
          return (
            <View
              role="button"
              accessibilityLabel={`${t().label} theme`}
              accessibilityState={{ selected: active() }}
              onPress={() => updatePreferences({ readerTheme: t().value })}
              style={{ backgroundColor: theme().paper, borderCurve: "continuous", ...swatchTransition }}
              class={`flex-1 items-center gap-0.5 rounded-(--radius) border-2 py-1.5 hover:scale-[1.03] active:scale-95 ${
                active() ? "border-primary" : "border-border"
              }`}
            >
              <Text class="text-sm font-semibold" style={{ color: theme().ink }}>
                Aa
              </Text>
              <Text class="text-[10px]" style={{ color: theme().ink }}>
                {t().label}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** Color scheme + dual-scheme reader theme controls shared across the app. */
export function AppearanceControls() {
  return (
    <>
      <SettingRow label="Color scheme" icon="contrast">
        <ColorSchemeControl />
      </SettingRow>
      <SettingRow label="Theme" icon="palette">
        <ReaderThemePicker />
      </SettingRow>
    </>
  );
}

/** Page transition picker (Cover / Scroll / Refresh / Fade / None) + optional toggle. */
export function PageTransitionControls(props: { showToggle?: boolean }) {
  const prefs = () => preferences();
  return (
    <View class="gap-2.5">
      <SettingRow label="Page transition" icon="layers">
        <SegmentedControl
          accessibilityLabel="Page transition"
          value={prefs().pageTransition}
          options={TRANSITIONS}
          wrap={true}
          fullWidth={true}
          onChange={(pageTransition) => updatePreferences({ pageTransition })}
        />
      </SettingRow>
      <If when={props.showToggle}>
        <SwitchRow
          label="Animate page turns"
          icon="sparkles"
          description="Animate click and keyboard turns. Dragging the page always follows the pointer."
          checked={prefs().animatePageTurns}
          onChange={(animatePageTurns) => updatePreferences({ animatePageTurns })}
        />
      </If>
    </View>
  );
}

/** Continuous-scroll column width and page gap for wide desktop windows. */
export function ContinuousScrollControls() {
  const prefs = () => preferences();
  return (
    <View class="gap-3">
      <SettingRow label={`Page width · ${Math.round(prefs().webtoonPageWidth)}%`} icon="moveHorizontal">
        <Slider
          tone="surface"
          min={50}
          max={100}
          step={5}
          value={prefs().webtoonPageWidth}
          accessibilityLabel="Scroll page width"
          onChange={(webtoonPageWidth) => updatePreferences({ webtoonPageWidth })}
        />
      </SettingRow>
      <SettingRow label={`Gap between pages · ${Math.round(prefs().webtoonPageGap)} pt`} icon="arrowUpDown">
        <Slider
          tone="surface"
          min={0}
          max={32}
          step={2}
          value={prefs().webtoonPageGap}
          accessibilityLabel="Gap between pages"
          onChange={(webtoonPageGap) => updatePreferences({ webtoonPageGap })}
        />
      </SettingRow>
    </View>
  );
}

/** Preloading window profile: how many nearby pages are extracted & decoded ahead. */
export function PreloadControls() {
  const prefs = () => preferences();
  const hint = () => {
    switch (prefs().preloadProfile) {
      case "lowMemory":
        return "Warms 1 page back and 3 ahead to use less memory.";
      case "fastTurns":
        return "Keeps 5 pages back and 7 ahead extracted and decoded for instant turns.";
      default:
        return "Warms 3 pages back and 5 ahead for smooth turns and balanced memory.";
    }
  };
  return (
    <View class="gap-2">
      <SettingRow label="Image preloading" icon="gauge">
        <SegmentedControl
          accessibilityLabel="Image preloading"
          value={prefs().preloadProfile}
          options={PRELOAD_PROFILES}
          fullWidth={true}
          onChange={(preloadProfile) => updatePreferences({ preloadProfile })}
        />
      </SettingRow>
      <Text class="text-[11px] text-muted-foreground">{hint()}</Text>
    </View>
  );
}

function Stepper(props: {
  label: string;
  icon?: IconName;
  value: string;
  onDecrease: () => void;
  onIncrease: () => void;
  decreaseDisabled?: boolean;
  increaseDisabled?: boolean;
  onReset?: () => void;
}) {
  return (
    <View class="flex-row items-center justify-between gap-2">
      <View class="flex-row items-center gap-1.5">
        {props.icon ? <Icon name={props.icon} size={sizes.iconSm} tint={token("muted-foreground")} /> : null}
        <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      </View>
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

/** Desktop zoom stepper for the open book (`⌘−` / `⌘+` / `⌘0`). */
export function ZoomControl() {
  const r = useReader();
  const pct = () => Math.round(r.zoom() * 100);
  return (
    <Stepper
      label="Zoom"
      icon="zoomIn"
      value={`${pct()}%`}
      decreaseDisabled={pct() <= 25}
      increaseDisabled={pct() >= 500}
      onDecrease={r.zoomOut}
      onIncrease={r.zoomIn}
      onReset={pct() !== 100 ? r.resetZoom : undefined}
    />
  );
}

/** Layout, direction, transition, fit and backdrop controls for comics and PDFs. */
export function ComicDisplayControls(props: { scope: "book" | "defaults" }) {
  const r = useReader();
  const isBook = () => props.scope === "book";
  const current = () => (isBook() ? r.settings() : defaultSettings());
  const update = (patch: Parameters<typeof updateDefaultSettings>[0]) =>
    isBook() ? r.updateSettings(patch) : updateDefaultSettings(patch);
  const rotation = () => ((r.settings().rotation % 360) + 360) % 360;
  const isDual = () => current().layout === "double" || current().layout === "auto";

  return (
    <View class="gap-3.5">
      <SettingRow label="Layout" icon="layoutGrid">
        <SegmentedControl
          accessibilityLabel="Layout"
          value={current().layout}
          options={LAYOUTS}
          fullWidth={true}
          onChange={(layout) => update({ layout })}
        />
      </SettingRow>
      <SettingRow label="Direction" icon="arrowLeftRight">
        <SegmentedControl
          accessibilityLabel="Reading direction"
          value={current().direction}
          options={DIRECTIONS}
          fullWidth={true}
          onChange={(direction) => update({ direction })}
        />
      </SettingRow>
      <If when={isBook() && current().layout !== "continuous"}>
        <SettingRow label="Page transition" icon="layers">
          <SegmentedControl
            accessibilityLabel="Page transition"
            value={preferences().pageTransition}
            options={TRANSITIONS}
            wrap={true}
            fullWidth={true}
            onChange={(pageTransition) => updatePreferences({ pageTransition })}
          />
        </SettingRow>
      </If>
      <SettingRow label="Fit" icon="fit">
        <SegmentedControl
          accessibilityLabel="Fit mode"
          value={current().fit}
          options={FITS}
          fullWidth={true}
          onChange={(fit) => update({ fit })}
        />
      </SettingRow>
      <If when={isBook()}>
        <ZoomControl />
        <SwitchRow
          label="Show page number"
          icon="hash"
          checked={preferences().showPageNumber}
          onChange={(showPageNumber) => updatePreferences({ showPageNumber })}
        />
      </If>
      <SwitchRow
        label="Cover stands alone"
        icon="file"
        description={isBook() ? undefined : "Show the first page by itself in Auto and Double Page modes."}
        checked={current().coverAlone}
        disabled={!isDual()}
        onChange={(coverAlone) => update({ coverAlone })}
      />
      <If when={isBook()}>
        <SettingRow label={`Rotation${rotation() ? ` · ${rotation()}°` : ""}`} icon="rotateCw">
          <View class="flex-row items-center gap-1.5">
            <Button label="Left" icon="rotateCcw" variant="secondary" size="sm" onPress={r.rotateLeft} />
            <Button label="Reset" variant="ghost" size="sm" disabled={rotation() === 0} onPress={r.resetRotation} />
            <Button label="Right" icon="rotateCw" variant="secondary" size="sm" onPress={r.rotateRight} />
          </View>
        </SettingRow>
      </If>
      <If when={isBook()}>
        <AppearanceControls />
        <SwitchRow
          label="Blurred backdrop"
          icon="image"
          checked={preferences().blurredBackground}
          onChange={(blurredBackground) => updatePreferences({ blurredBackground })}
        />
      </If>
    </View>
  );
}

/** Flow, spread columns and page-turn transition for text EPUBs. In the HUD
 * popover (`"popover"`) edits the open EPUB; in Settings (`"settings"`) edits
 * the defaults for newly opened books. */
export function EpubLayoutControls(props: { scope: "popover" | "settings" }) {
  const r = useReader();
  const bookLayout = () => (props.scope === "popover" && r.isEpub() ? r.settings().layout : null);
  const layout = (): LayoutMode => bookLayout() ?? defaultSettings().layout;
  const setLayout = (mode: LayoutMode) =>
    bookLayout() !== null ? r.updateSettings({ layout: mode }) : updateDefaultSettings({ layout: mode });

  return (
    <View class="gap-3.5">
      <SettingRow label="Flow" icon="bookOpen">
        <SegmentedControl
          accessibilityLabel="Reading flow"
          value={layout() === "continuous" ? "scroll" : "paged"}
          options={FLOWS}
          onChange={(flow) => setLayout(flow === "scroll" ? "continuous" : "auto")}
        />
      </SettingRow>
      <SettingRow label="Pages per view" icon="layoutGrid">
        <SegmentedControl
          accessibilityLabel="Pages per view"
          disabled={layout() === "continuous"}
          value={layout() === "continuous" ? "auto" : layout()}
          options={COLUMNS}
          onChange={(mode) => setLayout(mode)}
        />
      </SettingRow>
      <If when={layout() !== "continuous"}>
        <PageTransitionControls />
      </If>
    </View>
  );
}

/** Font family, size, line height, margins and alignment for text EPUBs. */
export function EpubTypographyControls() {
  const prefs = () => preferences();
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
      <Stepper
        label="Font size"
        icon="type"
        value={`${size()}%`}
        decreaseDisabled={size() <= 70}
        increaseDisabled={size() >= 200}
        onDecrease={() => set({ epubFontSize: Math.max(0.7, Math.round((prefs().epubFontSize - 0.1) * 10) / 10) })}
        onIncrease={() => set({ epubFontSize: Math.min(2.0, Math.round((prefs().epubFontSize + 0.1) * 10) / 10) })}
        onReset={size() !== 100 ? () => set({ epubFontSize: 1 }) : undefined}
      />
      <Stepper
        label="Line height"
        icon="arrowUpDown"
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
      <SettingRow label={`Margins · ${Math.round(prefs().epubPageMargins)} pt`} icon="moveHorizontal">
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
      <SettingRow label="Font" icon="type">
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
      <SettingRow label="Alignment" icon="alignLeft">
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

/** Full theme, layout and typography controls for the in-reader EPUB Display popover. */
export function EpubDisplayControls() {
  return (
    <View class="gap-3.5">
      <AppearanceControls />
      <EpubLayoutControls scope="popover" />
      <EpubTypographyControls />
    </View>
  );
}
