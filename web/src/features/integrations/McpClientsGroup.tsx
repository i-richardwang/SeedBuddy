import { Plug, Unplug } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { McpClient } from "../../domain/auth/integrations";
import { removeMcpClient } from "../../functions/integrations";
import { m } from "../../paraglide/messages";
import { CopyableCode } from "../../ui/CopyableCode";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import { Modal } from "../../ui/kit/Modal";
import { SettingsGroup } from "../../ui/kit/Settings";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { Timestamp } from "../../ui/Timestamp";
import { apiScopeLabel } from "./labels";

export function McpClientsGroup({
  mcpClients,
  mcpUrl,
  empty,
}: {
  mcpClients: McpClient[];
  mcpUrl: string;
  empty: (connect: () => void) => ReactNode;
}) {
  const [connecting, setConnecting] = useState(false);
  const connect = () => setConnecting(true);

  return (
    <>
      <SettingsGroup
        title={m.integrations_mcp_clients()}
        extra={
          mcpClients.length > 0 ? (
            <Button size="small" icon={Plug} onClick={connect}>
              {m.mcp_connect_client()}
            </Button>
          ) : null
        }
      >
        <Table
          narrow="cards"
          variant="borderless"
          aria-label={m.integrations_mcp_clients()}
          empty={mcpClients.length === 0 ? empty(connect) : undefined}
        >
          <TableHeader>
            <tr>
              <TableHead>{m.mcp_column_client()}</TableHead>
              <TableHead>{m.scopes_label()}</TableHead>
              <TableHead>{m.mcp_column_approved()}</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">{m.column_actions()}</span>
              </TableHead>
            </tr>
          </TableHeader>
          <TableBody>
            {mcpClients.map((client) => (
              <McpClientRow key={client.id} client={client} />
            ))}
          </TableBody>
        </Table>
      </SettingsGroup>
      <Modal
        open={connecting}
        onClose={() => setConnecting(false)}
        title={m.mcp_connect_client()}
        footer={null}
      >
        <Flexbox gap={16}>
          <Text size="xs" type="secondary">
            {m.mcp_connect_dialog_description()}
          </Text>
          <CopyableCode label={m.mcp_endpoint_label()} value={mcpUrl} />
          <CopyableCode
            label="Claude Code"
            value={`claude mcp add --transport http seedbuddy ${mcpUrl}`}
          />
          <CopyableCode
            label="Codex"
            value={`codex mcp add seedbuddy --url ${mcpUrl}`}
          />
        </Flexbox>
      </Modal>
    </>
  );
}

function McpClientRow({ client }: { client: McpClient }) {
  const confirmDestructive = useConfirmDestructive();

  return (
    <TableRow>
      <TableCell cellSlot="title">{client.name}</TableCell>
      <TableCell cellLabel={m.scopes_label()}>
        <Flexbox horizontal gap={4} wrap="wrap">
          {client.scopes.map((server) => (
            <Tag key={server} size="small">
              {apiScopeLabel(server)}
            </Tag>
          ))}
        </Flexbox>
      </TableCell>
      <TableCell cellLabel={m.mcp_column_approved()}>
        <Timestamp value={client.lastGrantedAt} />
      </TableCell>
      <TableCell cellSlot="actions" className="text-end">
        <ActionIcon
          icon={Unplug}
          size="small"
          danger
          title={m.mcp_disconnect()}
          onClick={() =>
            confirmDestructive({
              title: m.mcp_disconnect_title({ name: client.name }),
              confirmLabel: m.mcp_disconnect_confirm(),
              failure: m.mcp_not_disconnected(),
              onConfirm: async () => {
                await removeMcpClient({ data: { client: client.id } });
              },
              onSuccess: () => {
                toast.success(m.mcp_disconnected({ name: client.name }));
              },
            })
          }
        />
      </TableCell>
    </TableRow>
  );
}
