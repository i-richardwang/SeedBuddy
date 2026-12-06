import { Ban, KeyRound, LogOut, Trash2, UserRoundCheck } from "lucide-react";
import { useState } from "react";

import type { UserAccount } from "../../domain/auth/schema";
import {
  removeUser,
  removeUserSessions,
  updateUserPassword,
  updateUserStatus,
} from "../../functions/users";
import { m } from "../../paraglide/messages";
import { RowMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { toast } from "../../ui/kit/Toast";
import { PasswordField } from "../../ui/PasswordField";

export function UserMenu({ account }: { account: UserAccount }) {
  const confirmDestructive = useConfirmDestructive();
  const { busy, run } = useAsyncAction();
  const [resetting, setResetting] = useState(false);

  const act = (work: () => Promise<unknown>, failure: string, done?: string) =>
    void run(work, failure, {
      onSuccess: () => {
        if (done) toast.success(done);
      },
    });

  return (
    <>
      <RowMenu
        label={m.item_actions({ name: account.name })}
        busy={busy}
        items={[
          {
            key: "reset-password",
            icon: KeyRound,
            label: m.user_menu_reset_password(),
            onClick: () => setResetting(true),
          },
          {
            key: "revoke",
            icon: LogOut,
            label: m.user_menu_sign_out_everywhere(),
            onClick: () =>
              confirmDestructive({
                title: m.user_sign_out_everywhere_title({ name: account.name }),
                content: m.user_sign_out_everywhere_body(),
                confirmLabel: m.user_sign_out_everywhere_confirm(),
                failure: m.user_not_signed_out_everywhere({
                  name: account.name,
                }),
                onConfirm: async () => {
                  await removeUserSessions({ data: { user: account.id } });
                },
                onSuccess: () => {
                  toast.success(
                    m.user_signed_out_everywhere({ name: account.name }),
                  );
                },
              }),
          },
          account.banned
            ? {
                key: "reinstate",
                icon: UserRoundCheck,
                label: m.user_menu_reinstate(),
                onClick: () =>
                  act(
                    () =>
                      updateUserStatus({
                        data: { user: account.id, suspended: false },
                      }),
                    m.user_not_reinstated(),
                  ),
              }
            : {
                key: "suspend",
                icon: Ban,
                label: m.user_menu_suspend(),
                onClick: () =>
                  confirmDestructive({
                    title: m.user_suspend_title({ name: account.name }),
                    content: m.user_suspend_body(),
                    confirmLabel: m.user_suspend_confirm(),
                    failure: m.user_not_suspended(),
                    onConfirm: async () => {
                      await updateUserStatus({
                        data: { user: account.id, suspended: true },
                      });
                    },
                  }),
              },
          { type: "divider" },
          {
            key: "delete",
            icon: Trash2,
            danger: true,
            label: m.user_menu_delete(),
            onClick: () =>
              confirmDestructive({
                title: m.item_delete_title({ name: account.name }),
                content: m.user_delete_body(),
                confirmLabel: m.user_delete_confirm(),
                failure: m.user_not_deleted(),
                onConfirm: async () => {
                  await removeUser({ data: { user: account.id } });
                },
                onSuccess: () => {
                  toast.success(m.item_deleted({ name: account.name }));
                },
              }),
          },
        ]}
      />
      <ResetPasswordDialog
        account={account}
        open={resetting}
        onClose={() => setResetting(false)}
      />
    </>
  );
}

const FORM_ID = "reset-password";

function ResetPasswordDialog({
  account,
  open,
  onClose,
}: {
  account: UserAccount;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={open}>
      {(afterClose) => (
        <ResetPasswordSession
          account={account}
          open={open}
          onClose={onClose}
          afterClose={afterClose}
        />
      )}
    </DialogSession>
  );
}

function ResetPasswordSession({
  account,
  open,
  onClose,
  afterClose,
}: {
  account: UserAccount;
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
      title={m.user_reset_password_title({ name: account.name })}
      okText={m.user_reset_password_submit()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const password = String(form.get("password") ?? "");
          void action.run(
            () => updateUserPassword({ data: { user: account.id, password } }),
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
          label={m.new_password_label()}
          description={m.user_reset_password_description()}
          disabled={action.busy}
          autoFocus
          onChange={action.clearError}
        />
      </Form>
    </FormDialog>
  );
}
