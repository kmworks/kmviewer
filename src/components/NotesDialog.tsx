import { resource, Scroll, Text, View } from "nsh";
import type { BookNotes } from "kmviewer-native";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const EMPTY: BookNotes = { info: [], rightToLeft: null, notes: [] };

/** Book metadata (`ComicInfo.xml`) and bundled text notes (`⌘I`). */
export function NotesDialog() {
  const r = useReader();
  const data = resource(
    () => (r.isNotesOpen() ? r.currentBook() : null),
    async (book) => (book ? book.notes() : EMPTY),
  );
  const notes = () => data() ?? EMPTY;
  const empty = () => !data.loading() && notes().info.length === 0 && notes().notes.length === 0;

  return (
    <Dialog
      open={r.isNotesOpen()}
      onOpenChange={r.setNotesOpen}
      title="Book Info & Notes"
      icon="info"
      width={480}
      footer={<Button label="Done" variant="primary" size="sm" onPress={() => r.setNotesOpen(false)} />}
    >
      <Scroll style={{ maxHeight: 420 }} contentStyle={{ gap: 16, paddingRight: 4 }}>
        <If when={data.loading()}>
          <Text class="text-xs text-muted-foreground">Loading…</Text>
        </If>
        <If when={empty()}>
          <Text class="text-xs text-muted-foreground">
            This book has no ComicInfo.xml metadata or bundled text notes.
          </Text>
        </If>

        <If when={notes().info.length > 0}>
          <View class="gap-1.5">
            <Text role="header" accessibilityLevel={3} class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Metadata
            </Text>
            <View class="gap-1">
              <Each of={notes().info} key={(f) => f.label}>
                {(field) => (
                  <View selectable={true} class="flex-row gap-3">
                    <Text class="w-24 shrink-0 text-xs text-muted-foreground">{field().label}</Text>
                    <Text class="flex-1 text-xs text-foreground">{field().value}</Text>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>

        <Each of={notes().notes} key={(n) => n.name}>
          {(note) => (
            <View class="gap-1.5">
              <Text role="header" accessibilityLevel={3} class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {note().name}
              </Text>
              <View selectable={true} class="rounded-(--radius) border border-border bg-muted p-3">
                <Text class="text-xs text-foreground">{note().text}</Text>
              </View>
            </View>
          )}
        </Each>
      </Scroll>
    </Dialog>
  );
}
