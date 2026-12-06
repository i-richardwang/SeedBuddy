import { Search, SearchX, Trash2 } from "lucide-react";
import { useState } from "react";

import type { InboxPhoto } from "../../domain/photos/read-model";
import { removePhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { usePagedSearch } from "../../ui/hooks/usePagedSearch";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination } from "../../ui/kit/Pagination";
import { PreviewThumb } from "../../ui/kit/PreviewLayout";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSelectionCell,
  TableSelectionHead,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { Timestamp } from "../../ui/Timestamp";
import { previewSrc } from "../../ui/viewport/picture";
import { dishStatusLabel } from "../images/dish-status";

export function InboxPhotosTable({ photos }: { photos: InboxPhoto[] }) {
  const confirm = useConfirmDestructive();
  const { query, setQuery, shown, pagination } = usePagedSearch(photos, {
    text: (photo) => photo.filename,
  });
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const digests = new Set(photos.map((photo) => photo.digest));
  const activeSelected = [...selected].filter((digest) => digests.has(digest));
  const activeSelectedSet = new Set(activeSelected);
  const shownSelectedCount = shown.filter((photo) =>
    activeSelectedSet.has(photo.digest),
  ).length;
  const allShownSelected =
    shown.length > 0 && shownSelectedCount === shown.length;
  const someShownSelected = shownSelectedCount > 0 && !allShownSelected;

  const toggle = (targetDigests: readonly string[], checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(
        [...previous].filter((digest) => digests.has(digest)),
      );
      for (const digest of targetDigests) {
        if (checked) next.add(digest);
        else next.delete(digest);
      }
      return next;
    });
  };

  return (
    <Table
      aria-label={m.photos_label()}
      size="small"
      narrow="cards"
      toolbar={
        photos.length > 0 ? (
          <Flexbox
            horizontal
            align="center"
            justify="space-between"
            gap={8}
            wrap="wrap"
            className="w-full"
          >
            <Input
              aria-label={m.inbox_search()}
              className="w-48"
              placeholder={m.inbox_search()}
              prefix={<Icon icon={Search} size={14} />}
              size="small"
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
            {activeSelected.length > 0 ? (
              <Button
                danger
                icon={Trash2}
                size="small"
                onClick={() =>
                  confirm({
                    title: m.inbox_remove_selected_confirm({
                      count: activeSelected.length,
                    }),
                    content: m.inbox_clear_description(),
                    confirmLabel: m.inbox_remove_selected({
                      count: activeSelected.length,
                    }),
                    failure: m.inbox_remove_failed(),
                    onConfirm: () =>
                      removePhotos({ data: { digests: activeSelected } }),
                    onSuccess: () => setSelected(new Set()),
                  })
                }
              >
                {m.inbox_remove_selected({ count: activeSelected.length })}
              </Button>
            ) : null}
          </Flexbox>
        ) : undefined
      }
      footer={pagination ? <Pagination {...pagination} /> : undefined}
      empty={
        shown.length === 0 ? (
          <Empty
            icon={SearchX}
            title={photos.length ? m.inbox_no_matches() : m.inbox_empty()}
            action={
              query ? (
                <Button size="small" onClick={() => setQuery("")}>
                  {m.clear_filters()}
                </Button>
              ) : undefined
            }
          />
        ) : undefined
      }
    >
      <TableHeader>
        <tr>
          <TableSelectionHead
            checked={allShownSelected}
            indeterminate={someShownSelected}
            disabled={shown.length === 0}
            onChange={(checked) =>
              toggle(
                shown.map((photo) => photo.digest),
                checked,
              )
            }
          />
          <TableHead>{m.image_label()}</TableHead>
          <TableHead>{m.corpus_dish_label()}</TableHead>
          <TableHead className="w-44">{m.inbox_column_uploaded()}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {shown.map((photo) => {
          const isSelected = activeSelectedSet.has(photo.digest);
          return (
            <TableRow
              key={photo.digest}
              data-state={isSelected ? "selected" : undefined}
            >
              <TableSelectionCell
                aria-label={m.inbox_select_photo({ name: photo.filename })}
                checked={isSelected}
                onChange={(checked) => toggle([photo.digest], checked)}
              />
              <TableCell cellSlot="title">
                <Flexbox horizontal align="center" gap={10}>
                  <PreviewThumb src={previewSrc(photo.digest)} alt="" />
                  <span>{photo.filename}</span>
                </Flexbox>
              </TableCell>
              <TableCell cellLabel={m.corpus_dish_label()}>
                <Text
                  as="span"
                  type={photo.dishStatus === "absent" ? "warning" : "secondary"}
                >
                  {dishStatusLabel(photo.dishStatus)}
                </Text>
              </TableCell>
              <TableCell
                cellLabel={m.inbox_column_uploaded()}
                className="whitespace-nowrap"
              >
                <Timestamp value={photo.addedAt} />
              </TableCell>
              <TableCell cellSlot="actions" className="text-end">
                <ActionIcon
                  icon={Trash2}
                  size="small"
                  title={m.remove_action()}
                  onClick={() =>
                    confirm({
                      title: m.inbox_remove_one({ name: photo.filename }),
                      confirmLabel: m.remove_action(),
                      failure: m.inbox_remove_failed(),
                      onConfirm: () =>
                        removePhotos({ data: { digests: [photo.digest] } }),
                      onSuccess: () => toggle([photo.digest], false),
                    })
                  }
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
