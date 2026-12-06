import { Search, SearchX, Trash2 } from "lucide-react";

import type { InboxPhoto } from "../../domain/photos/read-model";
import { removePhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { usePagedSearch } from "../../ui/hooks/usePagedSearch";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Empty } from "../../ui/kit/Empty";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination } from "../../ui/kit/Pagination";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { previewSrc } from "../../ui/viewport/picture";
import { dishStatusLabel } from "../images/dish-status";

export function InboxPhotosTable({ photos }: { photos: InboxPhoto[] }) {
  const confirm = useConfirmDestructive();
  const { query, setQuery, shown, pagination } = usePagedSearch(photos, {
    text: (photo) => photo.filename,
  });
  return (
    <Table
      aria-label={m.photo_inbox()}
      size="small"
      narrow="cards"
      toolbar={
        photos.length > 0 ? (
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
        ) : undefined
      }
      footer={pagination ? <Pagination {...pagination} /> : undefined}
      empty={
        <Empty
          icon={SearchX}
          title={photos.length ? m.inbox_no_matches() : m.inbox_empty()}
        />
      }
    >
      <TableHeader>
        <tr>
          <TableHead>{m.image_label()}</TableHead>
          <TableHead>{m.corpus_dish_label()}</TableHead>
          <TableHead className="w-40">{m.image_dimensions_label()}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {shown.map((photo) => (
          <TableRow key={photo.digest}>
            <TableCell cellSlot="title">
              <div className="flex items-center gap-3">
                <img
                  src={previewSrc(photo.digest)}
                  alt=""
                  loading="lazy"
                  className="h-12 w-16 object-contain"
                />
                <span>{photo.filename}</span>
              </div>
            </TableCell>
            <TableCell cellLabel={m.corpus_dish_label()}>
              {dishStatusLabel(photo.dishStatus)}
            </TableCell>
            <TableCell cellLabel={m.image_dimensions_label()}>
              {m.image_dimensions_value({
                width: photo.width,
                height: photo.height,
              })}
            </TableCell>
            <TableCell cellSlot="actions" className="text-end">
              <ActionIcon
                icon={Trash2}
                title={m.remove_action()}
                onClick={() =>
                  confirm({
                    title: m.inbox_remove_one({ name: photo.filename }),
                    confirmLabel: m.remove_action(),
                    failure: m.inbox_remove_failed(),
                    onConfirm: () =>
                      removePhotos({ data: { digests: [photo.digest] } }),
                  })
                }
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
