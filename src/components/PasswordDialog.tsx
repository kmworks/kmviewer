import { Button } from "../ui/Button";
import { Dialog, Field } from "../ui/Dialog";
import {
  cancelPassword,
  passwordPrompt,
  submitPassword,
} from "../store";

/** Prompts for the password of an encrypted archive (ZIP, RAR, 7Z or PDF). */
export function PasswordDialog() {
  // Uncontrolled field: avoids controlled-value round-trips while typing fast.
  let password = "";
  const prompt = () => passwordPrompt();

  const submit = () => {
    if (!prompt()) return;
    void submitPassword(password);
  };

  return (
    <Dialog
      open={prompt() !== null}
      onOpenChange={(open) => {
        if (open) password = "";
        else cancelPassword();
      }}
      title="Password Required"
      description={prompt() ? `“${prompt()!.name}” is password protected.` : undefined}
      footer={
        <>
          <Button label="Cancel" variant="secondary" size="sm" onPress={cancelPassword} />
          <Button label="Unlock" variant="primary" size="sm" onPress={submit} />
        </>
      }
    >
      <Field
        label="Password"
        defaultValue=""
        onChange={(v) => {
          password = v;
        }}
        onSubmit={submit}
        error={prompt()?.error ?? null}
        placeholder="Archive password"
        masked={true}
        autoFocus={true}
        keyboardType="default"
      />
    </Dialog>
  );
}
