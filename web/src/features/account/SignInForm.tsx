import { Lock, Mail } from "lucide-react";
import { useState } from "react";

import { m } from "../../paraglide/messages";
import { AuthPage } from "../../ui/AuthPage";
import { errorMessage } from "../../ui/errors";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { Icon } from "../../ui/kit/Icon";
import { Input, InputPassword } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";
import { authClient, continuation } from "./client";

// Password step includes a hidden username field so password managers associate the email/password pair.
export function SignInForm({ destination }: { destination: string }) {
  const navigateAfterWrite = useNavigateAfterWrite();
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submitPassword = async (currentEmail: string, password: string) => {
    setBusy(true);
    setError(null);
    try {
      const { data, error: signInError } = await authClient.signIn.email({
        email: currentEmail,
        password,
      });
      if (signInError) {
        setError(
          signInError.status === 401 || signInError.status === 403
            ? m.login_rejected()
            : (signInError.message ?? m.login_rejected()),
        );
        return;
      }
      const next = continuation(data) ?? destination;
      if (next !== destination) {
        window.location.assign(next);
        return;
      }
      await navigateAfterWrite({ href: destination });
    } catch (cause) {
      setError(errorMessage(cause) || m.login_not_completed());
    } finally {
      setBusy(false);
    }
  };

  if (email === null) {
    return (
      <AuthPage
        title={m.login_heading({ app: m.app_name() })}
        actions={
          <Text as="p" size="xs" type="secondary" className="text-center">
            {m.login_description()}
          </Text>
        }
      >
        <Form
          onSubmit={(event) => {
            event.preventDefault();
            setEmail(draft.trim());
          }}
        >
          <Form.Field name="email" label={m.email_label()} labelHidden>
            <Input
              size="large"
              required
              autoFocus
              type="email"
              autoComplete="username"
              placeholder={m.login_email_placeholder()}
              prefix={<Icon icon={Mail} />}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </Form.Field>
          <Button block htmlType="submit" size="large" type="primary">
            {m.login_next()}
          </Button>
        </Form>
      </AuthPage>
    );
  }

  return (
    <AuthPage
      title={m.login_password_heading()}
      description={email}
      actions={
        <div className="flex justify-center">
          <Button
            size="small"
            type="text"
            disabled={busy}
            onClick={() => {
              setError(null);
              setEmail(null);
            }}
          >
            <Text as="span" size="xs" type="secondary">
              {m.login_back_to_email()}
            </Text>
          </Button>
        </div>
      }
    >
      <Form
        errors={error ? { password: error } : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void submitPassword(email, String(form.get("password") ?? ""));
        }}
      >
        <input
          hidden
          readOnly
          autoComplete="username"
          name="username"
          type="email"
          value={email}
        />
        <Form.Field name="password" label={m.account_password()} labelHidden>
          <InputPassword
            size="large"
            required
            disabled={busy}
            autoFocus
            autoComplete="current-password"
            placeholder={m.login_password_placeholder()}
            prefix={<Icon icon={Lock} />}
            onChange={() => setError(null)}
          />
        </Form.Field>
        <Button
          block
          htmlType="submit"
          size="large"
          type="primary"
          loading={busy}
        >
          {m.login_submit()}
        </Button>
      </Form>
    </AuthPage>
  );
}
