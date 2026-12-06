import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { z } from "zod";

import {
  ConsentDecision,
  ConsentDecisionSkeleton,
} from "../features/account/ConsentDecision";
import { getOAuthClient } from "../functions/integrations";
import { getSession } from "../functions/session";
import { m } from "../paraglide/messages";
import { AuthPage } from "../ui/AuthPage";
import { documentTitle } from "../ui/documentTitle";
import { errorMessage } from "../ui/errors";
import { Alert } from "../ui/kit/Alert";
import { Button } from "../ui/kit/Button";
import { Flexbox } from "../ui/kit/Flex";

// Preserve extra signed OAuth query params via .loose() so the auth client can
// forward them with the consent decision.
export const Route = createFileRoute("/consent")({
  validateSearch: z
    .object({
      client_id: z.string(),
      scope: z.string().optional(),
    })
    .loose(),
  loaderDeps: ({ search }) => ({
    clientId: search.client_id,
    scopes: search.scope?.split(" "),
  }),
  loader: async ({ deps }) => {
    const [client, { user }] = await Promise.all([
      getOAuthClient({ data: deps }),
      getSession(),
    ]);
    return { client, user };
  },
  head: ({ loaderData }) => ({
    meta: [
      {
        title: documentTitle(
          loaderData && m.consent_title({ client: loaderData.client.name }),
        ),
      },
    ],
  }),
  pendingComponent: ConsentDecisionSkeleton,
  component: ConsentPage,
  notFoundComponent: UnknownClientPage,
  errorComponent: ConsentError,
});

function ConsentPage() {
  const { client, user } = Route.useLoaderData();
  return <ConsentDecision client={client} user={user} />;
}

function UnknownClientPage() {
  return (
    <AuthPage
      centered
      title={m.consent_unknown_client()}
      actions={
        <Button block size="large" render={<Link to="/experiments" />}>
          {m.consent_return_home({ app: m.app_name() })}
        </Button>
      }
    >
      <Alert type="warning" title={m.consent_unknown_client_description()} />
    </AuthPage>
  );
}

function ConsentError({ error }: { error: Error }) {
  const router = useRouter();
  return (
    <AuthPage
      centered
      title={m.consent_not_loaded()}
      description={m.consent_not_loaded_description()}
      actions={
        <Flexbox gap={12}>
          <Button
            block
            size="large"
            type="primary"
            onClick={() => void router.invalidate()}
          >
            {m.retry_action()}
          </Button>
          <Button block size="large" render={<Link to="/experiments" />}>
            {m.consent_return_home({ app: m.app_name() })}
          </Button>
        </Flexbox>
      }
    >
      <Alert type="error" title={errorMessage(error)} />
    </AuthPage>
  );
}
