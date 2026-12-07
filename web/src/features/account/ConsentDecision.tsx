import { AppWindow } from "lucide-react";
import { useState } from "react";

import { loginPath } from "../../domain/auth/navigation";
import type { WorkbenchUser } from "../../domain/auth/schema";
import type { getOAuthClient } from "../../functions/integrations";
import { m } from "../../paraglide/messages";
import { AuthPage } from "../../ui/AuthPage";
import { BrandLogo } from "../../ui/BrandLogo";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { AuthConnection } from "../../ui/kit/AuthLayout";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import { PageSkeleton } from "../../ui/kit/PageSkeleton";
import { Skeleton } from "../../ui/kit/Skeleton";
import { Text } from "../../ui/kit/Text";
import { apiScopeDescription, apiScopeLabel } from "../integrations/labels";
import { authClient, continuation } from "./client";

const connection = (
  <AuthConnection
    client={AppWindow}
    product={<BrandLogo className="size-7" />}
  />
);

export function ConsentDecision({
  client,
  user,
}: {
  client: Awaited<ReturnType<typeof getOAuthClient>>;
  user: WorkbenchUser;
}) {
  const decision = useAsyncAction();
  const switcher = useAsyncAction();
  const [choice, setChoice] = useState<boolean | null>(null);
  const [decided, setDecided] = useState(false);
  const pending = decision.busy || switcher.busy || decided;

  const decide = (accept: boolean) => {
    if (accept && !client.scopes.length) return;
    setChoice(accept);
    void decision.run(
      async () => {
        const { data, error } = await authClient.oauth2.consent({ accept });
        if (error) throw new Error(error.message ?? m.consent_not_granted());
        const next = continuation(data);
        if (!next) throw new Error(m.consent_expired());
        return next;
      },
      m.consent_not_granted(),
      {
        invalidate: false,
        onSuccess: (next) => {
          window.location.assign(next);
          setDecided(true);
        },
      },
    );
  };

  const switchAccount = () => {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    void switcher.run(
      async () => {
        const { error } = await authClient.signOut();
        if (error) throw new Error(error.message);
      },
      m.account_not_signed_out(),
      {
        invalidate: false,
        onSuccess: () => {
          window.location.assign(loginPath(returnTo));
          setDecided(true);
        },
      },
    );
  };

  return (
    <AuthPage
      centered
      hero={connection}
      title={m.consent_title({ client: client.name })}
      description={
        <Flexbox gap={4} align="center">
          {m.consent_description({
            client: client.name,
            product: m.app_name(),
          })}
          {client.uri ? (
            <Text
              as="span"
              size="xs"
              type="tertiary"
              weight="regular"
              className="break-all"
            >
              {client.uri}
            </Text>
          ) : null}
        </Flexbox>
      }
      actions={
        <ConsentDecisions
          canAllow={client.scopes.length > 0}
          choice={decision.busy || decided ? choice : null}
          disabled={switcher.busy}
          onDecide={decide}
        />
      }
    >
      <Flexbox gap={16}>
        <Block
          horizontal
          align="center"
          justify="space-between"
          gap={12}
          padding={12}
          variant="outlined"
        >
          <Text size="xs" type="secondary" className="min-w-0 flex-1">
            {m.consent_signed_in_as({ name: user.name, email: user.email })}
          </Text>
          <Button
            size="small"
            type="text"
            disabled={pending && !switcher.busy}
            loading={switcher.busy}
            onClick={switchAccount}
          >
            {m.consent_switch_account()}
          </Button>
        </Block>
        {client.scopes.length > 0 ? (
          <Flexbox gap={8}>
            <Text as="span" size="xs" weight="medium" type="tertiary">
              {m.consent_servers()}
            </Text>
            <Flexbox gap={4}>
              {client.scopes.map((server) => (
                <Block key={server} padding={16} variant="filled">
                  <Flexbox gap={4}>
                    <Text weight="medium">{apiScopeLabel(server)}</Text>
                    <Text size="xs" type="secondary">
                      {apiScopeDescription(server)}
                    </Text>
                  </Flexbox>
                </Block>
              ))}
            </Flexbox>
          </Flexbox>
        ) : (
          <Alert type="warning" title={m.consent_no_permissions()} />
        )}
      </Flexbox>
    </AuthPage>
  );
}

export function ConsentDecisionSkeleton() {
  return (
    <PageSkeleton>
      <AuthPage
        centered
        hero={connection}
        title={<Skeleton.Inline width="9em" />}
        description={<Skeleton.Inline width="16em" />}
        actions={
          <Flexbox gap={12}>
            <Button block size="large" type="primary" disabled>
              {m.consent_allow()}
            </Button>
            <Button block size="large" disabled>
              {m.consent_deny()}
            </Button>
          </Flexbox>
        }
      >
        <Flexbox aria-hidden gap={16}>
          <Skeleton height={44} />
          <Skeleton height={80} />
        </Flexbox>
      </AuthPage>
    </PageSkeleton>
  );
}

function ConsentDecisions({
  canAllow,
  choice,
  disabled,
  onDecide,
}: {
  canAllow: boolean;
  choice: boolean | null;
  disabled: boolean;
  onDecide: (accept: boolean) => void;
}) {
  return (
    <Flexbox gap={12}>
      <Button
        block
        size="large"
        type="primary"
        disabled={!canAllow || disabled || choice === false}
        loading={choice === true}
        onClick={() => onDecide(true)}
      >
        {m.consent_allow()}
      </Button>
      <Button
        block
        size="large"
        disabled={disabled || choice === true}
        loading={choice === false}
        onClick={() => onDecide(false)}
      >
        {m.consent_deny()}
      </Button>
    </Flexbox>
  );
}
