import { createFileRoute } from "@tanstack/react-router";
import { KeyRound, Plug, Plus } from "lucide-react";

import { ApiKeysGroup } from "../../features/integrations/ApiKeysGroup";
import { McpClientsGroup } from "../../features/integrations/McpClientsGroup";
import { getIntegrations } from "../../functions/integrations";
import { m } from "../../paraglide/messages";
import { documentTitle } from "../../ui/documentTitle";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { TableSkeleton } from "../../ui/kit/PageSkeleton";
import { SettingsGroupSkeleton } from "../../ui/kit/Settings";
import { SettingsPage, SettingsPageSkeleton } from "../../ui/Page";

export const Route = createFileRoute("/_workbench/integrations")({
  loader: () => getIntegrations(),
  staticData: { crumbs: () => [{ label: m.integrations_label() }] },
  head: () => ({
    meta: [{ title: documentTitle(m.integrations_label()) }],
  }),
  pendingComponent: () => (
    <SettingsPageSkeleton>
      <SettingsGroupSkeleton>
        <TableSkeleton variant="borderless" rows={2} />
      </SettingsGroupSkeleton>
      <SettingsGroupSkeleton>
        <TableSkeleton variant="borderless" rows={2} />
      </SettingsGroupSkeleton>
    </SettingsPageSkeleton>
  ),
  component: IntegrationsPage,
});

function IntegrationsPage() {
  const { apiKeys, mcpClients, mcpUrl } = Route.useLoaderData();

  return (
    <SettingsPage title={m.integrations_label()}>
      <ApiKeysGroup
        apiKeys={apiKeys}
        empty={(create) => (
          <Empty
            icon={KeyRound}
            title={m.api_key_empty()}
            description={m.api_key_empty_description()}
            action={
              <Button type="primary" icon={Plus} onClick={create}>
                {m.integrations_new_key()}
              </Button>
            }
          />
        )}
      />
      <McpClientsGroup
        mcpClients={mcpClients}
        mcpUrl={mcpUrl}
        empty={(connect) => (
          <Empty
            icon={Plug}
            title={m.mcp_empty()}
            description={m.mcp_empty_description()}
            action={
              <Button icon={Plug} onClick={connect}>
                {m.mcp_connect_client()}
              </Button>
            }
          />
        )}
      />
    </SettingsPage>
  );
}
