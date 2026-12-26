import { effect, keymap, signal, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import { useReader } from "../reader";
import { IconButton } from "../ui/Button";
import { enterMotion } from "../ui/Motion";

/** Floating Find bar that searches recognized text across the whole book. */
export function FindBar() {
  const r = useReader();
  const text = signal("");
  let debounce: ReturnType<typeof setTimeout> | null = null;

  const jump = (delta: 1 | -1) => {
    const page = r.stepFind(delta);
    if (page !== null) r.goToPage(page, { keepZoom: true, direction: delta });
  };

  const scheduleSearch = (value: string) => {
    text.set(value.trim());
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      void r.runFind(value);
    }, 250);
  };

  effect(() => {
    if (!r.isFindOpen()) return;
    keymap.bind({ escape: () => r.setFindOpen(false) }, { when: "always", overFocused: true });
    return () => {
      if (debounce) clearTimeout(debounce);
      debounce = null;
    };
  });

  const status = () => {
    const progress = r.findProgress();
    const hits = r.findHits();
    if (progress) {
      return hits.length > 0
        ? `${hits.length} found · ${progress.scanned}/${progress.total}`
        : `Scanning ${progress.scanned}/${progress.total}…`;
    }
    if (!text().trim()) return "";
    if (hits.length === 0) return "No results";
    return `${r.findActiveIndex() + 1} of ${hits.length}`;
  };

  return (
    <View
      testID="find-bar"
      style={{
        position: "absolute",
        top: 12,
        left: 0,
        right: 0,
        alignItems: "center",
        pointerEvents: "box-none",
      }}
    >
      <View
        style={[
          {
            borderRadius: 9999,
            borderCurve: "continuous",
            glassEffect: "regular",
            glassTintColor: token("reader-hud"),
            backdropFilter: "blur(20px)",
            transformOrigin: "50% 0%",
          },
          enterMotion("popover"),
        ]}
        class="w-[440px] max-w-[90%] flex-row items-center gap-1 border border-reader-hud-border bg-reader-hud/90 p-1 shadow-lg"
      >
        <Input
          defaultValue=""
          onChange={({ value }) => scheduleSearch(value)}
          onSubmit={() => jump(1)}
          autoFocus={true}
          placeholder="Find in book…"
          accessibilityLabel="Find in book"
          returnKeyType="search"
          class="h-7 flex-1 rounded-full bg-reader-hud-hover px-3 text-xs text-reader-foreground"
        />
        <Text class="min-w-[72px] text-right text-[11px] text-reader-muted" style={{ fontVariant: ["tabular-nums"] }}>
          {status()}
        </Text>
        <IconButton
          icon="chevronUp"
          label="Previous match"
          disabled={r.findHits().length === 0}
          onPress={() => jump(-1)}
        />
        <IconButton
          icon="chevronDown"
          label="Next match"
          disabled={r.findHits().length === 0}
          onPress={() => jump(1)}
        />
        <IconButton icon="x" label="Close Find" onPress={() => r.setFindOpen(false)} />
      </View>
    </View>
  );
}
