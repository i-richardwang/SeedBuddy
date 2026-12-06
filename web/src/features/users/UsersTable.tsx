import { Search, SearchX } from "lucide-react";

import type { UserAccount } from "../../domain/auth/schema";
import { updateUserRole } from "../../functions/users";
import { m } from "../../paraglide/messages";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { usePagedSearch } from "../../ui/hooks/usePagedSearch";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination } from "../../ui/kit/Pagination";
import { Status } from "../../ui/kit/Status";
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
import { RoleSelect } from "./RoleSelect";
import { UserMenu } from "./UserMenu";

const SEARCH_THRESHOLD = 5;

export function UsersTable({
  accounts,
  currentUserId,
}: {
  accounts: UserAccount[];
  currentUserId: string;
}) {
  const { query, setQuery, shown, pagination } = usePagedSearch(accounts, {
    text: (account) => `${account.name} ${account.email}`,
  });
  const showSearch = accounts.length > SEARCH_THRESHOLD || query.length > 0;

  return (
    <Table
      narrow="cards"
      aria-label={m.users_label()}
      toolbar={
        showSearch ? (
          <Input
            aria-label={m.users_search()}
            className="w-56"
            placeholder={m.users_search()}
            prefix={<Icon icon={Search} size={14} />}
            size="small"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        ) : undefined
      }
      footer={pagination ? <Pagination {...pagination} /> : undefined}
      empty={
        shown.length === 0 ? (
          <Empty icon={SearchX} title={m.users_no_matches()} />
        ) : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableHead>{m.name_label({ kind: "person" })}</TableHead>
          <TableHead>{m.email_label()}</TableHead>
          <TableHead className="w-40">{m.role_label()}</TableHead>
          <TableHead>{m.status_label()}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {shown.map((account) => (
          <UserRow
            key={account.id}
            account={account}
            self={account.id === currentUserId}
          />
        ))}
      </TableBody>
    </Table>
  );
}

function UserRow({ account, self }: { account: UserAccount; self: boolean }) {
  const { busy, run } = useAsyncAction();

  return (
    <TableRow>
      <TableCell cellSlot="title">
        <Flexbox horizontal align="center" gap={8}>
          {account.name}
          {self ? <Tag size="small">{m.users_you()}</Tag> : null}
        </Flexbox>
      </TableCell>
      <TableCell cellLabel={m.email_label()}>{account.email}</TableCell>
      <TableCell cellLabel={m.role_label()}>
        <RoleSelect
          aria-label={m.user_role_of({ name: account.name })}
          value={account.role}
          size="small"
          variant="borderless"
          disabled={self || busy}
          onChange={(role) => {
            if (role === account.role) return;
            void run(
              () => updateUserRole({ data: { user: account.id, role } }),
              m.user_role_not_changed(),
            );
          }}
        />
      </TableCell>
      <TableCell cellLabel={m.status_label()}>
        {account.banned ? (
          <Status tone="warning">{m.user_status_suspended()}</Status>
        ) : (
          <Text as="span" type="secondary">
            {m.active_label()}
          </Text>
        )}
      </TableCell>
      <TableCell cellSlot="actions" className="text-end">
        {self ? null : <UserMenu account={account} />}
      </TableCell>
    </TableRow>
  );
}
