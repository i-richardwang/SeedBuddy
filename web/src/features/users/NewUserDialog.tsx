import { useState } from "react";

import type { UserRole } from "../../domain/auth/schema";
import { createUser } from "../../functions/users";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { PasswordField } from "../../ui/PasswordField";
import { RoleSelect } from "./RoleSelect";

const FORM_ID = "new-user";

export function NewUserDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={open}>
      {(afterClose) => (
        <NewUserSession open={open} onClose={onClose} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function NewUserSession({
  open,
  onClose,
  afterClose,
}: {
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [role, setRole] = useState<UserRole>("member");

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.users_new()}
      okText={m.user_create_submit()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const name = String(form.get("name") ?? "");
          const email = String(form.get("email") ?? "");
          const password = String(form.get("password") ?? "");
          void action.run(
            () => createUser({ data: { name, email, password, role } }),
            m.user_not_added(),
            { onSuccess: onClose },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <Form.Field
          label={m.name_label({ kind: "person" })}
          name="name"
          required
        >
          <Input
            name="name"
            autoComplete="off"
            autoFocus
            disabled={action.busy}
            onChange={action.clearError}
          />
        </Form.Field>
        <Form.Field label={m.email_label()} name="email" required>
          <Input
            name="email"
            type="email"
            autoComplete="off"
            disabled={action.busy}
            onChange={action.clearError}
          />
        </Form.Field>
        <PasswordField
          label={m.user_dialog_initial_password_label()}
          disabled={action.busy}
          onChange={action.clearError}
        />
        <Form.Field label={m.role_label()}>
          <RoleSelect
            value={role}
            onChange={(next) => {
              setRole(next);
              action.clearError();
            }}
            disabled={action.busy}
          />
        </Form.Field>
      </Form>
    </FormDialog>
  );
}
