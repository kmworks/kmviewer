import { platform, Scroll, signal, Text, token, View } from "nsh";
import { preferences, resetAllSettings, updatePreferences } from "../store";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { animatePresence } from "../ui/Motion";
import { Slider } from "../ui/Slider";
import { SwitchRow } from "../ui/Switch";
import { curves, type IconName, motion, sizes } from "../ui/tokens";
import {
  AppearanceControls,
  ComicDisplayControls,
  ContinuousScrollControls,
  EpubLayoutControls,
  EpubTypographyControls,
  PageTransitionControls,
  PreloadControls,
  SettingRow,
  SettingSection,
} from "./DisplayControls";

type Tab = "general" | "comics" | "books";

const TABS: readonly { id: Tab; label: string; icon: IconName }[] = [
  { id: "general", label: "General", icon: "settings" },
  { id: "comics", label: "Comics & PDF", icon: "bookOpen" },
  { id: "books", label: "Books (EPUB)", icon: "type" },
];

/** App settings organized by reader type: General, Comics & PDF, Books (EPUB). */
export function SettingsDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const prefs = () => preferences();
  const tab = signal<Tab>("general");

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Settings"
      icon="settings"
      width={660}
      footer={
        <View class="flex-1 flex-row items-center justify-between">
          <Button label="Reset to Defaults" variant="ghost" size="sm" onPress={resetAllSettings} />
          <Button label="Done" variant="primary" size="sm" onPress={() => props.onOpenChange(false)} />
        </View>
      }
    >
      <View class="flex-row gap-4" style={{ height: 470 }}>
        <View class="w-[148px] gap-1 rounded-(--radius) bg-secondary/60 p-1.5 self-start">
          <Each of={TABS} key={(t) => t.id}>
            {(t) => {
              const active = () => tab() === t().id;
              return (
                <View
                  role="button"
                  accessibilityLabel={t().label}
                  accessibilityState={{ selected: active() }}
                  onPress={() => {
                    if (active()) return;
                    animatePresence();
                    tab.set(t().id);
                  }}
                  style={{
                    transitionProperty: "background-color, transform",
                    transitionDuration: motion.press,
                    transitionTimingFunction: curves.standard,
                  }}
                  class={`flex-row items-center gap-2 rounded-[6px] px-2.5 py-1.5 active:scale-[0.98] ${
                    active() ? "bg-background shadow-sm" : "hover:bg-accent/60"
                  }`}
                >
                  <Icon name={t().icon} size={sizes.iconSm} tint={token(active() ? "foreground" : "muted-foreground")} />
                  <Text
                    class={`text-xs ${active() ? "font-medium text-foreground" : "text-muted-foreground"}`}
                    style={{
                      transitionProperty: "color",
                      transitionDuration: motion.press,
                      transitionTimingFunction: curves.standard,
                    }}
                  >
                    {t().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <Scroll class="flex-1" contentStyle={{ gap: 18, paddingRight: 6, paddingBottom: 8 }}>
          {tab() === "general" ? (
            <>
              <SettingSection title="Appearance" icon="palette">
                <AppearanceControls />
              </SettingSection>
              <SettingSection title="Windows" icon="appWindow">
                <SwitchRow
                  label="Reopen books from last session"
                  icon="history"
                  description="Restore the windows that were open when you quit."
                  checked={prefs().reopenWindows}
                  onChange={(reopenWindows) => updatePreferences({ reopenWindows })}
                />
              </SettingSection>
              <SettingSection title="Full Screen" icon="maximize">
                <SwitchRow
                  label="Always show controls in full screen"
                  icon="eye"
                  checked={prefs().alwaysShowHudFullscreen}
                  onChange={(alwaysShowHudFullscreen) => updatePreferences({ alwaysShowHudFullscreen })}
                />
                <SwitchRow
                  label="Hide pointer in full screen"
                  icon="mousePointer"
                  description="Hides the mouse pointer after it sits idle while controls are hidden."
                  checked={prefs().hideCursorFullscreen}
                  onChange={(hideCursorFullscreen) => updatePreferences({ hideCursorFullscreen })}
                />
              </SettingSection>
              <SettingSection title={platform.os === "macos" ? "Text Recognition" : "Text Selection"} icon="scanText">
                <SwitchRow
                  label={platform.os === "macos" ? "Recognize text on pages" : "Select text in PDFs and EPUBs"}
                  icon="scanText"
                  description={
                    platform.os === "macos"
                      ? "Select, copy and search text on pages (on-device OCR), in PDFs and in EPUBs."
                      : "Select, copy and search text in PDFs and EPUBs."
                  }
                  checked={prefs().liveText}
                  onChange={(liveText) => updatePreferences({ liveText })}
                />
              </SettingSection>
            </>
          ) : tab() === "comics" ? (
            <>
              <SettingSection title="New Books" icon="bookOpen">
                <Text class="text-[11px] text-muted-foreground">
                  Defaults for comics opened for the first time; each book remembers its own settings.
                </Text>
                <ComicDisplayControls scope="defaults" />
              </SettingSection>
              <SettingSection title="Page Turn" icon="layers">
                <PageTransitionControls showToggle={true} />
                <SwitchRow
                  label="Two-finger swipe to turn pages"
                  icon="hand"
                  description="Swipe horizontally with two fingers on a trackpad when the whole page fits."
                  checked={prefs().swipePaging}
                  onChange={(swipePaging) => updatePreferences({ swipePaging })}
                />
              </SettingSection>
              <SettingSection title="Appearance" icon="palette">
                <SwitchRow
                  label="Blurred backdrop"
                  icon="image"
                  description="Fill the background with a blurred, dimmed copy of the current page."
                  checked={prefs().blurredBackground}
                  onChange={(blurredBackground) => updatePreferences({ blurredBackground })}
                />
                <SwitchRow
                  label="Show page number while reading"
                  icon="hash"
                  description="Displays a quiet page number badge at the bottom outer corner of each page."
                  checked={prefs().showPageNumber}
                  onChange={(showPageNumber) => updatePreferences({ showPageNumber })}
                />
                <SwitchRow
                  label="Show progress bar while reading"
                  icon="gauge"
                  description="Displays a thin progress bar along the bottom edge while controls are hidden."
                  checked={prefs().showProgressBar}
                  onChange={(showProgressBar) => updatePreferences({ showProgressBar })}
                />
                <SwitchRow
                  label="Page shadow"
                  icon="layers"
                  description="Draws a soft shadow around pages and under sliding Cover turns."
                  checked={prefs().showPageShadow}
                  onChange={(showPageShadow) => updatePreferences({ showPageShadow })}
                />
                <SwitchRow
                  label="Controls gradient background"
                  icon="sparkles"
                  description="Adds a soft dark scrim behind the floating top and bottom controls."
                  checked={prefs().controlsGradient}
                  onChange={(controlsGradient) => updatePreferences({ controlsGradient })}
                />
              </SettingSection>
              <SettingSection title="Zoom" icon="zoomIn">
                <SwitchRow
                  label="Double-click to zoom"
                  icon="mousePointer"
                  description="Double-click a page to zoom to 2× at the pointer; double-click again to fit."
                  checked={prefs().doubleClickZoom}
                  onChange={(doubleClickZoom) => updatePreferences({ doubleClickZoom })}
                />
                <SwitchRow
                  label="Constrain scaling to original resolution"
                  icon="fit"
                  description="Small pages are not enlarged past their pixel size in fit modes."
                  checked={prefs().constrainUpscale}
                  onChange={(constrainUpscale) => updatePreferences({ constrainUpscale })}
                />
              </SettingSection>
              <SettingSection title="Continuous Scroll" icon="scrollText">
                <ContinuousScrollControls />
              </SettingSection>
              <SettingSection title="Performance" icon="gauge">
                <PreloadControls />
              </SettingSection>
              <SettingSection title="Loupe" icon="search">
                <SettingRow label={`Diameter · ${Math.round(prefs().loupeDiameter)} pt`} icon="zoomIn">
                  <Slider
                    tone="surface"
                    min={120}
                    max={320}
                    step={10}
                    value={prefs().loupeDiameter}
                    accessibilityLabel="Loupe diameter"
                    onChange={(loupeDiameter) => updatePreferences({ loupeDiameter })}
                  />
                </SettingRow>
                <SettingRow label={`Magnification · ${prefs().loupeZoom.toFixed(1)}×`} icon="search">
                  <Slider
                    tone="surface"
                    min={1.5}
                    max={4}
                    step={0.5}
                    value={prefs().loupeZoom}
                    accessibilityLabel="Loupe magnification"
                    onChange={(loupeZoom) => updatePreferences({ loupeZoom })}
                  />
                </SettingRow>
              </SettingSection>
            </>
          ) : (
            <>
              <SettingSection title="Layout" icon="sliders">
                <EpubLayoutControls scope="settings" />
              </SettingSection>
              <SettingSection title="Typography" icon="type">
                <Text class="text-[11px] text-muted-foreground">
                  Applies to text EPUBs. Comic EPUBs open in the paged image reader.
                </Text>
                <EpubTypographyControls />
              </SettingSection>
            </>
          )}
        </Scroll>
      </View>
    </Dialog>
  );
}
