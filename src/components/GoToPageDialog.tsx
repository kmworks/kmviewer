import { createMotion, signal } from "nsh";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Dialog, Field } from "../ui/Dialog";

/** Modal page jump dialog (Cmd/Ctrl+G). */
export function GoToPageDialog() {
  const r = useReader();
  const text = signal(String(r.currentPage() + 1));
  const tried = signal(false);
  const shake = createMotion();
  const count = () => r.bookInfo()?.pageCount ?? 1;
  const parsed = () => Number.parseInt(text(), 10);
  const error = () => {
    if (!tried()) return null;
    const n = parsed();
    if (!Number.isFinite(n) || n < 1 || n > count()) {
      return `Enter a page number between 1 and ${count()}.`;
    }
    return null;
  };

  const submit = () => {
    tried.set(true);
    if (error()) {
      void shake.play("shake");
      return;
    }
    r.goToPage(parsed() - 1);
    r.setGoToOpen(false);
  };

  return (
    <Dialog
      open={r.isGoToOpen()}
      onOpenChange={(open) => {
        if (open) {
          text.set(String(r.currentPage() + 1));
          tried.set(false);
        }
        r.setGoToOpen(open);
      }}
      title="Go to Page"
      icon="hash"
      description={`This book has ${count()} pages.`}
      footer={
        <>
          <Button label="Cancel" variant="secondary" size="sm" onPress={() => r.setGoToOpen(false)} />
          <Button label="Go" variant="primary" size="sm" onPress={submit} />
        </>
      }
    >
      <Field
        label="Page number"
        value={text()}
        onChange={(v) => text.set(v.replace(/[^0-9]/g, ""))}
        onSubmit={submit}
        error={error()}
        placeholder={`1–${count()}`}
        style={shake.style}
      />
    </Dialog>
  );
}
