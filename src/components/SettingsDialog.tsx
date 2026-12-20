import { type JSX, platform, Scroll, Text, View } from "nsh";
import type { BackgroundStyle, FitMode, LayoutMode, ReadingDirection } from "kmviewer-native";
import {
  defaultSettings,
  preferences,
  resetAllSettings,
  updateDefaultSettings,
  updatePreferences,
} from "../store";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { SegmentedControl, type SegmentOption } from "../ui/SegmentedControl";
import { Slider } from "../ui/Slider";
import { SwitchRow } from "../ui/Switch";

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

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <View class="gap-2">
      <Text role="header" accessibilityLevel={3} class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {props.title}
      </Text>
      <View class="gap-2.5">{props.children}</View>
    </View>
  );
}

function LabeledRow(props: { label: string; children: JSX.Element }) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      {props.children}
    </View>
  );
}

/** App settings: defaults applied to newly opened books and global reader preferences. */
export function SettingsDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const prefs = () => preferences();
  const defaults = () => defaultSettings();

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Settings"
      description="Defaults apply to books opened for the first time; each book remembers its own reading settings."
      width={460}
      footer={
        <View class="flex-1 flex-row items-center justify-between">
          <Button label="Reset to Defaults" variant="ghost" size="sm" onPress={resetAllSettings} />
          <Button label="Done" variant="primary" size="sm" onPress={() => props.onOpenChange(false)} />
        </View>
      }
    >
      <Scroll style={{ maxHeight: 460 }} contentStyle={{ gap: 18, paddingRight: 4 }}>
        <Section title="New Books">
          <LabeledRow label="Reading direction">
            <SegmentedControl
              accessibilityLabel="Default reading direction"
              value={defaults().direction}
              options={DIRECTIONS}
              onChange={(direction) => updateDefaultSettings({ direction })}
            />
          </LabeledRow>
          <LabeledRow label="Layout">
            <SegmentedControl
              accessibilityLabel="Default layout"
              value={defaults().layout}
              options={LAYOUTS}
              onChange={(layout) => updateDefaultSettings({ layout })}
            />
          </LabeledRow>
          <LabeledRow label="Fit">
            <SegmentedControl
              accessibilityLabel="Default fit"
              value={defaults().fit}
              options={FITS}
              onChange={(fit) => updateDefaultSettings({ fit })}
            />
          </LabeledRow>
          <SwitchRow
            label="Cover stands alone"
            description="Show the first page by itself in Double Page mode."
            checked={defaults().coverAlone}
            onChange={(coverAlone) => updateDefaultSettings({ coverAlone })}
          />
        </Section>

        <Section title="Reading">
          <LabeledRow label="Background">
            <SegmentedControl
              accessibilityLabel="Reader background"
              value={prefs().backgroundStyle}
              options={BACKGROUNDS}
              onChange={(backgroundStyle) => updatePreferences({ backgroundStyle })}
            />
          </LabeledRow>
          <SwitchRow
            label="Constrain scaling to original resolution"
            description="Small pages are not enlarged past their pixel size in fit modes."
            checked={prefs().constrainUpscale}
            onChange={(constrainUpscale) => updatePreferences({ constrainUpscale })}
          />
          <SwitchRow
            label="Two-finger swipe to turn pages"
            checked={prefs().swipePaging}
            onChange={(swipePaging) => updatePreferences({ swipePaging })}
          />
          <SwitchRow
            label="Always show controls in full screen"
            checked={prefs().alwaysShowHudFullscreen}
            onChange={(alwaysShowHudFullscreen) => updatePreferences({ alwaysShowHudFullscreen })}
          />
          <SwitchRow
            label="Hide pointer in full screen"
            description="Hides the mouse pointer in full screen while controls are hidden."
            checked={prefs().hideCursorFullscreen}
            onChange={(hideCursorFullscreen) => updatePreferences({ hideCursorFullscreen })}
          />
        </Section>

        <Section title="Loupe">
          <LabeledRow label={`Diameter · ${Math.round(prefs().loupeDiameter)} pt`}>
            <Slider
              tone="surface"
              min={120}
              max={320}
              step={10}
              value={prefs().loupeDiameter}
              accessibilityLabel="Loupe diameter"
              onChange={(loupeDiameter) => updatePreferences({ loupeDiameter })}
            />
          </LabeledRow>
          <LabeledRow label={`Magnification · ${prefs().loupeZoom.toFixed(1)}×`}>
            <Slider
              tone="surface"
              min={1.5}
              max={4}
              step={0.5}
              value={prefs().loupeZoom}
              accessibilityLabel="Loupe magnification"
              onChange={(loupeZoom) => updatePreferences({ loupeZoom })}
            />
          </LabeledRow>
        </Section>

        <Section title={platform.os === "macos" ? "Text Recognition" : "Text Selection"}>
          <SwitchRow
            label={platform.os === "macos" ? "Recognize text on pages" : "Select text in PDFs"}
            description={
              platform.os === "macos"
                ? "Select, copy and search text on pages (on-device OCR) and in PDFs."
                : "Select, copy and search text in PDFs."
            }
            checked={prefs().liveText}
            onChange={(liveText) => updatePreferences({ liveText })}
          />
        </Section>

        <Section title="Windows">
          <SwitchRow
            label="Reopen books from last session"
            description="Restore the windows that were open when you quit."
            checked={prefs().reopenWindows}
            onChange={(reopenWindows) => updatePreferences({ reopenWindows })}
          />
        </Section>
      </Scroll>
    </Dialog>
  );
}
