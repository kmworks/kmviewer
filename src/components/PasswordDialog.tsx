import { createMotion } from "nsh";
import { useReader } from "../reader";
import { Button } from "../ui/Button";
import { Dialog, Field } from "../ui/Dialog";

/** Prompts for the password of an encrypted archive (ZIP, RAR, 7Z or PDF). */
export function PasswordDialog() {
  const r = useReader();
  // Uncontrolled field: avoids controlled-value round-trips while typing fast.
  let password = "";
  const prompt = () => r.passwordPrompt();
  const shake = createMotion();

  const submit = () => {
    if (!prompt()) return;
    void r.submitPassword(password).then(() => {
      if (prompt()?.error) void shake.play("shake");
    });
  };

  return (
    <Dialog
      open={prompt() !== null}
      onOpenChange={(open) => {
        if (open) password = "";
        else r.cancelPassword();
      }}
      title="Password Required"
      icon="lock"
      description={prompt() ? `“${prompt()!.name}” is password protected.` : undefined}
      footer={
        <>
          <Button label="Cancel" variant="secondary" size="sm" onPress={r.cancelPassword} />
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
        style={shake.style}
      />
    </Dialog>
  );
}
