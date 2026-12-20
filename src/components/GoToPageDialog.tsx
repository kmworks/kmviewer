import { signal } from "nsh";
import { Button } from "../ui/Button";
import { Dialog, Field } from "../ui/Dialog";
import {
  bookInfo,
  currentPage,
  goToPage,
  isGoToOpen,
  setGoToOpen,
} from "../store";

/** Modal page jump dialog (Cmd/Ctrl+G). */
export function GoToPageDialog() {
  const text = signal(String(currentPage() + 1));
  const tried = signal(false);
  const count = () => bookInfo()?.pageCount ?? 1;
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
    if (error()) return;
    goToPage(parsed() - 1);
    setGoToOpen(false);
  };

  return (
    <Dialog
      open={isGoToOpen()}
      onOpenChange={(open) => {
        if (open) {
          text.set(String(currentPage() + 1));
          tried.set(false);
        }
        setGoToOpen(open);
      }}
      title="Go to Page"
      description={`This book has ${count()} pages.`}
      footer={
        <>
          <Button label="Cancel" variant="secondary" size="sm" onPress={() => setGoToOpen(false)} />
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
      />
    </Dialog>
  );
}
