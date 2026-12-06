import { useState } from "react";

import {
  API_SCOPES,
  type ApiScope,
  type IssuedApiKey,
  MAX_API_KEY_DAYS,
} from "../../domain/auth/integrations";
import { createApiKey } from "../../functions/integrations";
import { m } from "../../paraglide/messages";
import { CopyableCode } from "../../ui/CopyableCode";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { CheckboxGroup } from "../../ui/kit/Checkbox";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { Select } from "../../ui/kit/Select";
import { Text } from "../../ui/kit/Text";
import { RevealOnceDialog } from "../../ui/RevealOnceDialog";
import { apiScopeDescription, apiScopeLabel } from "./labels";

const FORM_ID = "new-api-key";

const EXPIRY_OPTIONS = [
  { id: "30", label: m.api_key_expiry_30_days, days: 30 },
  { id: "90", label: m.api_key_expiry_90_days, days: 90 },
  {
    id: String(MAX_API_KEY_DAYS),
    label: m.api_key_expiry_1_year,
    days: MAX_API_KEY_DAYS,
  },
  { id: "never", label: m.api_key_expiry_never, days: null },
] as const;

export function NewApiKeyDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [issued, setIssued] = useState<IssuedApiKey | null>(null);

  return (
    <>
      <DialogSession open={open}>
        {(afterClose) => (
          <NewApiKeySession
            open={open}
            onClose={onClose}
            afterClose={afterClose}
            onIssued={(apiKey) => {
              onClose();
              setIssued(apiKey);
            }}
          />
        )}
      </DialogSession>
      <RevealOnceDialog
        revealed={issued}
        title={m.api_key_issued_title()}
        hint={m.api_key_dialog_shown_once()}
        onClose={() => {
          setIssued(null);
        }}
      >
        {(apiKey) => (
          <CopyableCode
            value={apiKey.secret}
            label={m.api_key_dialog_secret_label()}
          />
        )}
      </RevealOnceDialog>
    </>
  );
}

function NewApiKeySession({
  open,
  onClose,
  afterClose,
  onIssued,
}: {
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
  onIssued: (apiKey: IssuedApiKey) => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [scopes, setScopes] = useState<ApiScope[]>(["experiments"]);
  const [scopesError, setScopesError] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<string>(EXPIRY_OPTIONS[0].id);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.integrations_new_key()}
      okText={m.api_key_create_submit()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const name = String(form.get("name") ?? "").trim();
          if (!name) return;
          if (scopes.length === 0) {
            setScopesError(m.api_key_scopes_required());
            return;
          }
          const expiresInDays =
            EXPIRY_OPTIONS.find((option) => option.id === expiry)?.days ?? null;
          void action.run(
            () => createApiKey({ data: { name, scopes, expiresInDays } }),
            m.api_key_not_created(),
            { invalidate: false, onSuccess: onIssued },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <Form.Field
          label={m.name_label({ kind: "thing" })}
          name="name"
          required
          validate={(value) =>
            String(value ?? "").trim() ? null : m.api_key_name_required()
          }
        >
          <Input
            name="name"
            autoComplete="off"
            autoFocus
            disabled={action.busy}
            placeholder={m.api_key_dialog_name_placeholder()}
            onChange={action.clearError}
          />
        </Form.Field>
        <Form.Field label={m.scopes_label()} required fieldset>
          <CheckboxGroup
            value={scopes}
            disabled={action.busy}
            options={API_SCOPES.map((scope) => ({
              value: scope,
              label: (
                <span className="flex flex-col gap-0.5">
                  <span>{apiScopeLabel(scope)}</span>
                  <Text as="span" size="xs" type="secondary">
                    {apiScopeDescription(scope)}
                  </Text>
                </span>
              ),
            }))}
            onChange={(next) => {
              const selected = API_SCOPES.filter((scope) =>
                next.includes(scope),
              );
              setScopes(selected);
              if (selected.length > 0) setScopesError(null);
              action.clearError();
            }}
          />
          {scopesError ? (
            <Text role="alert" size="xs" type="error">
              {scopesError}
            </Text>
          ) : null}
        </Form.Field>
        <Form.Field label={m.api_key_dialog_expires_label()}>
          <Select
            value={expiry}
            disabled={action.busy}
            options={EXPIRY_OPTIONS.map((option) => ({
              value: option.id,
              label: option.label(),
            }))}
            onChange={(next) => {
              setExpiry(next);
              action.clearError();
            }}
          />
        </Form.Field>
      </Form>
    </FormDialog>
  );
}
