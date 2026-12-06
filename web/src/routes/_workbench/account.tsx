import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { useState } from "react";

import { ChangePasswordDialog } from "../../features/account/ChangePasswordDialog";
import { authClient } from "../../features/account/client";
import { userRoleLabel } from "../../features/users/labels";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Button } from "../../ui/kit/Button";
import {
  SettingsGroup,
  SettingsRow,
  SettingsValueRow,
} from "../../ui/kit/Settings";
import { Text } from "../../ui/kit/Text";
import { SettingsPage } from "../../ui/Page";
import { ColorSchemeSelect, LanguageSelect } from "../../ui/preferences";

const workbench = getRouteApi("/_workbench");

export const Route = createFileRoute("/_workbench/account")({
  staticData: { crumbs: () => [{ label: m.account_label() }] },
  head: () => ({
    meta: [{ title: documentTitle(m.account_label()) }],
  }),
  component: AccountPage,
});

function AccountPage() {
  const { user } = workbench.useLoaderData();
  const [changingPassword, setChangingPassword] = useState(false);
  const navigateAfterWrite = useNavigateAfterWrite();
  const { busy: signingOut, run } = useAsyncAction();

  const signOut = () =>
    void run(
      async () => {
        const { error } = await authClient.signOut();
        if (error) throw new Error(error.message);
      },
      m.account_not_signed_out(),
      {
        invalidate: false,
        onSuccess: async () => {
          await navigateAfterWrite({ to: "/login" });
        },
      },
    );

  return (
    <SettingsPage title={m.account_label()}>
      <SettingsGroup title={m.account_profile()}>
        <SettingsValueRow label={m.name_label({ kind: "person" })}>
          {user.name}
        </SettingsValueRow>
        <SettingsValueRow label={m.email_label()}>
          {user.email}
        </SettingsValueRow>
        <SettingsValueRow label={m.role_label()}>
          {userRoleLabel(user.role)}
        </SettingsValueRow>
        <SettingsValueRow
          label={m.account_password()}
          action={
            <Button size="small" onClick={() => setChangingPassword(true)}>
              {m.account_change_password()}
            </Button>
          }
        >
          <Text as="span" aria-hidden type="tertiary">
            ••••••••
          </Text>
        </SettingsValueRow>
      </SettingsGroup>
      <SettingsGroup title={m.account_preferences()}>
        <SettingsRow label={m.account_language()}>
          <LanguageSelect />
        </SettingsRow>
        <SettingsRow label={m.account_color_scheme()}>
          <ColorSchemeSelect />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={m.account_session()}>
        <SettingsValueRow
          label={m.sign_out()}
          action={
            <Button
              danger
              icon={LogOut}
              loading={signingOut}
              size="small"
              onClick={signOut}
            >
              {m.sign_out()}
            </Button>
          }
        >
          <Text as="span" type="secondary">
            {m.account_sign_out_description()}
          </Text>
        </SettingsValueRow>
      </SettingsGroup>
      <ChangePasswordDialog
        open={changingPassword}
        onClose={() => setChangingPassword(false)}
      />
    </SettingsPage>
  );
}
