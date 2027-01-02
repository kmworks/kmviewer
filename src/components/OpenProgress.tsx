import { Text, View } from "nsh";
import { formatBytes, openStageLabel } from "../openProgress";
import { useReader } from "../reader";
import { ProgressBar } from "../ui/ProgressBar";

/** Stage label, progress bar and byte readout shown while a book opens.
 * Shared by the Welcome hero card and the in-reader opening overlay. */
export function OpenProgress(props: { tone?: "surface" | "reader"; testID?: string; class?: string }) {
  const r = useReader();
  const status = () => r.openingProgress();
  const label = () => openStageLabel(status()?.stage ?? null);
  const fraction = () => status()?.fraction ?? null;
  const percent = () => {
    const f = fraction();
    return f === null ? null : `${Math.round(f * 100)}%`;
  };
  const bytes = () => {
    const s = status();
    if (!s || s.bytesDone === null || s.bytesTotal === null || s.bytesTotal <= 0) return null;
    return `${formatBytes(s.bytesDone)} of ${formatBytes(s.bytesTotal)}`;
  };
  const reader = () => props.tone === "reader";

  return (
    <View testID={props.testID} class={`w-full max-w-[320px] gap-2 ${props.class ?? ""}`}>
      <View class="flex-row items-baseline justify-between gap-3">
        <Text
          class={`min-w-0 flex-1 text-xs font-medium ${reader() ? "text-popover-foreground" : "text-foreground"}`}
        >
          {label()}
        </Text>
        <If when={percent() !== null}>
          <Text class="shrink-0 text-[11px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {percent()}
          </Text>
        </If>
      </View>
      <ProgressBar value={fraction()} accessibilityLabel={label()} tone={props.tone} />
      <If when={bytes() !== null}>
        <Text class="text-[11px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
          {bytes()}
        </Text>
      </If>
    </View>
  );
}
