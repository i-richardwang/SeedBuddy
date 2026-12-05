import { createFileRoute } from "@tanstack/react-router";
import { KeyRound, Plug, Plus } from "lucide-react";

import { ApiKeysGroup } from "../../features/integrations/ApiKeysGroup";
import { McpClientsGroup } from "../../features/integrations/McpClientsGroup";
import { getIntegrations } from "../../functions/integrations";
import { m } from "../../paraglide/messages";
import { CopyableCode } from "../../ui/CopyableCode";
import { documentTitle } from "../../ui/documentTitle";
import { Button } from "../../ui/kit/Button";
import { CopyButton } from "../../ui/kit/CopyButton";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { TableSkeleton } from "../../ui/kit/PageSkeleton";
import {
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsValueRow,
} from "../../ui/kit/Settings";
import { Text } from "../../ui/kit/Text";
import { SettingsPage, SettingsPageSkeleton } from "../../ui/Page";

const MCP_SERVERS_ID = "mcp-servers";

export const Route = createFileRoute("/_workbench/integrations")({
  loader: () => getIntegrations(),
  staticData: { crumbs: () => [{ label: m.integrations_label() }] },
  head: () => ({
    meta: [{ title: documentTitle(m.integrations_label()) }],
  }),
  pendingComponent: () => (
    <SettingsPageSkeleton>
      <SettingsGroupSkeleton>
        <TableSkeleton rows={2} />
      </SettingsGroupSkeleton>
      <SettingsGroupSkeleton rows={1} />
      <SettingsGroupSkeleton>
        <TableSkeleton rows={2} />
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
      <SettingsGroup id={MCP_SERVERS_ID} title={m.integrations_mcp_servers()}>
        <SettingsValueRow label="MCP" action={<CopyButton content={mcpUrl} />}>
          <Text as="code" size="xs" title={mcpUrl}>
            {mcpUrl}
          </Text>
        </SettingsValueRow>
        <Flexbox className="p-4" gap={12}>
          <CopyableCode
            label="Claude Code"
            value={`claude mcp add --transport http seedbuddy ${mcpUrl}`}
          />
          <CopyableCode
            label="Codex"
            value={`codex mcp add seedbuddy --url ${mcpUrl}`}
          />
        </Flexbox>
      </SettingsGroup>
      <McpClientsGroup
        mcpClients={mcpClients}
        empty={
          <Empty
            icon={Plug}
            title={m.mcp_empty()}
            description={m.mcp_empty_description()}
            action={
              <Button render={<a href={`#${MCP_SERVERS_ID}`} />}>
                {m.mcp_empty_show_servers()}
              </Button>
            }
          />
        }
      />
    </SettingsPage>
  );
}
