import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { toast } from "../../ui/kit/Toast";
import { PasswordField } from "../../ui/PasswordField";
import { authClient } from "./client";

const FORM_ID = "change-password";

export function ChangePasswordDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={open}>
      {(afterClose) => (
        <ChangePasswordSession
          open={open}
          onClose={onClose}
          afterClose={afterClose}
        />
      )}
    </DialogSession>
  );
}

function ChangePasswordSession({
  open,
  onClose,
  afterClose,
}: {
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.account_change_password()}
      okText={m.account_change_password()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const currentPassword = String(values.get("currentPassword") ?? "");
          const newPassword = String(values.get("newPassword") ?? "");
          void action.run(
            async () => {
              const { error } = await authClient.changePassword({
                currentPassword,
                newPassword,
                revokeOtherSessions: true,
              });
              if (error) {
                throw new Error(error.message ?? m.password_not_changed());
              }
            },
            m.password_not_changed(),
            {
              onSuccess: () => {
                toast.success(m.password_changed());
                onClose();
              },
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <PasswordField
          label={m.account_current_password()}
          name="currentPassword"
          autoComplete="current-password"
          autoFocus
          disabled={action.busy}
          onChange={action.clearError}
        />
        <PasswordField
          label={m.new_password_label()}
          name="newPassword"
          disabled={action.busy}
          onChange={action.clearError}
        />
        <PasswordField
          label={m.account_confirm_password()}
          name="confirmation"
          disabled={action.busy}
          onChange={action.clearError}
          validate={(value, formValues) =>
            value === formValues.newPassword
              ? null
              : m.account_password_mismatch()
          }
        />
      </Form>
    </FormDialog>
  );
}
