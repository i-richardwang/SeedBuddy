import { Check, Pencil, Plus, Tag as TagIcon, Trash2, X } from "lucide-react";
import { useState } from "react";

import type { ModelTag } from "../../domain/corpus/schema";
import {
  createModelTag,
  deleteModelTag,
  renameModelTag,
} from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { DialogSession } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Input } from "../../ui/kit/Input";
import { Modal } from "../../ui/kit/Modal";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";

interface ManageTagsDialogProps {
  model: string;
  tags: (ModelTag & { count: number })[];
  open: boolean;
  onClose: () => void;
}

export function ManageTagsDialog(props: ManageTagsDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => <ManageTagsSession {...props} afterClose={afterClose} />}
    </DialogSession>
  );
}

function ManageTagsSession({
  model,
  tags,
  open,
  onClose,
  afterClose,
}: ManageTagsDialogProps & { afterClose: () => void }) {
  const [creating, setCreating] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const { busy, run } = useAsyncAction();

  const cancelEdit = () => {
    setEditingId(null);
    setEditingName("");
  };

  const create = () => {
    const trimmed = creating.trim();
    if (!trimmed) return;
    void run(
      () => createModelTag({ data: { model, tagName: trimmed } }),
      m.corpus_update_failed(),
      {
        onSuccess: () => setCreating(""),
      },
    );
  };

  const rename = (tag: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    void run(
      () => renameModelTag({ data: { model, tagId: tag, tagName: trimmed } }),
      m.corpus_update_failed(),
      {
        onSuccess: cancelEdit,
      },
    );
  };

  const confirm = useConfirmDestructive();
  const remove = (item: ModelTag & { count: number }) =>
    confirm({
      title: m.item_delete_title({ name: item.name }),
      content: m.corpus_tag_removal({ count: item.count }),
      confirmLabel: m.delete_action(),
      failure: m.corpus_update_failed(),
      onConfirm: async () => {
        await deleteModelTag({ data: { model, tagId: item.id } });
      },
      onSuccess: () => {
        cancelEdit();
        toast.success(m.corpus_tag_deleted());
      },
    });

  return (
    <Modal
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.corpus_manage_tags()}
      busy={busy}
      footer={
        <Button onClick={onClose} disabled={busy}>
          {m.ui_close()}
        </Button>
      }
    >
      <Flexbox gap={12}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <Flexbox horizontal gap={8} align="center">
            <Input
              aria-label={m.corpus_new_tag()}
              placeholder={m.corpus_tag_placeholder()}
              value={creating}
              onValueChange={setCreating}
              maxLength={80}
              disabled={busy}
            />
            <Button
              type="primary"
              htmlType="submit"
              icon={Plus}
              disabled={busy || !creating.trim()}
            >
              {m.add_action()}
            </Button>
          </Flexbox>
        </form>
        {tags.length === 0 ? (
          <Empty icon={TagIcon} title={m.corpus_tag_empty()} />
        ) : (
          <Block variant="outlined" padding={0}>
            <ul className="divide-y divide-border-secondary">
              {tags.map((item) => {
                const editing = editingId === item.id;
                return (
                  <li key={item.id} className="px-3 py-2">
                    {editing ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          rename(item.id);
                        }}
                      >
                        <Flexbox horizontal gap={8} align="center">
                          <Input
                            aria-label={m.corpus_tag_rename()}
                            size="small"
                            value={editingName}
                            onValueChange={setEditingName}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.stopPropagation();
                                event.preventDefault();
                                cancelEdit();
                              }
                            }}
                            maxLength={80}
                            disabled={busy}
                            autoFocus
                          />
                          <ActionIcon
                            icon={Check}
                            size="small"
                            title={m.save_action()}
                            disabled={busy || !editingName.trim()}
                            onClick={() => rename(item.id)}
                          />
                          <ActionIcon
                            icon={X}
                            size="small"
                            title={m.ui_cancel()}
                            disabled={busy}
                            onClick={cancelEdit}
                          />
                        </Flexbox>
                      </form>
                    ) : (
                      <Flexbox
                        horizontal
                        align="center"
                        justify="space-between"
                        gap={8}
                      >
                        <Flexbox
                          horizontal
                          align="center"
                          gap={8}
                          className="min-w-0 flex-1"
                        >
                          <Text ellipsis>{item.name}</Text>
                          <Text
                            as="span"
                            size="xs"
                            type="tertiary"
                            className="shrink-0 tabular-nums"
                          >
                            {m.corpus_sample_count({ count: item.count })}
                          </Text>
                        </Flexbox>
                        <Flexbox
                          horizontal
                          gap={4}
                          align="center"
                          className="shrink-0"
                        >
                          <ActionIcon
                            icon={Pencil}
                            size="small"
                            title={m.corpus_tag_rename()}
                            disabled={busy}
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingName(item.name);
                            }}
                          />
                          <ActionIcon
                            icon={Trash2}
                            size="small"
                            danger
                            title={m.delete_action()}
                            disabled={busy}
                            onClick={() => remove(item)}
                          />
                        </Flexbox>
                      </Flexbox>
                    )}
                  </li>
                );
              })}
            </ul>
          </Block>
        )}
      </Flexbox>
    </Modal>
  );
}
