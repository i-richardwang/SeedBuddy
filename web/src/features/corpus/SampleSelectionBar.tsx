import { ArrowLeftRight, Minus, Plus, Trash2 } from "lucide-react";

import type { ModelTag } from "../../domain/corpus/schema";
import {
  attachTag,
  detachTag,
  removeModelSamples,
  setSamplesSplit,
} from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Button } from "../../ui/kit/Button";
import { toast } from "../../ui/kit/Toast";
import { ToolbarButton } from "../../ui/kit/Toolbar";
import { type SelectionAction, SelectionBar } from "../../ui/SelectionBar";

export function SampleSelectionBar({
  model,
  tags,
  digests,
  clear,
  allLocked,
  selectAllMatching,
}: {
  model: string;
  tags: ModelTag[];
  digests: string[];
  clear: () => void;
  allLocked: boolean;
  selectAllMatching?: { count: number; onSelect: () => void };
}) {
  const action = useAsyncAction();
  const confirm = useConfirmDestructive();
  const actions: SelectionAction[] = [
    {
      key: "split",
      icon: ArrowLeftRight,
      label: m.image_split(),
      disabled: action.busy || allLocked,
      disabledReason: allLocked ? m.corpus_split_all_locked() : undefined,
      menu: (
        [
          { key: "train", label: m.image_split_train() },
          { key: "val", label: m.image_split_val() },
        ] as const
      ).map(({ key, label }) => ({
        key,
        label,
        onClick: () =>
          void action.run(
            () => setSamplesSplit({ data: { model, digests, split: key } }),
            m.corpus_update_failed(),
            {
              onSuccess: ({ updated, skipped }) => {
                // Samples of the same dishes move along, chosen or not.
                const along = updated - (digests.length - skipped);
                toast.success(
                  along > 0
                    ? m.corpus_split_result_dishes({ updated, along, skipped })
                    : m.corpus_split_result({ updated, skipped }),
                );
              },
            },
          ),
      })),
    },
  ];
  if (tags.length > 0) {
    for (const [key, label, apply, icon] of [
      ["attach", m.corpus_attach_tag(), attachTag, Plus],
      ["detach", m.corpus_detach_tag(), detachTag, Minus],
    ] as const) {
      actions.push({
        key,
        icon,
        label,
        disabled: action.busy,
        menu: tags.map((tag) => ({
          key: tag.id,
          label: tag.name,
          onClick: () =>
            void action.run(
              () => apply({ data: { model, tagId: tag.id, digests } }),
              m.corpus_update_failed(),
            ),
        })),
      });
    }
  }
  actions.push({
    key: "remove",
    icon: Trash2,
    danger: true,
    label: m.remove_action(),
    disabled: action.busy,
    onClick: () =>
      confirm({
        title: m.corpus_remove_selected({ count: digests.length }),
        confirmLabel: m.remove_action(),
        failure: m.corpus_image_not_removed(),
        onConfirm: async () => {
          await removeModelSamples({ data: { model, digests } });
        },
        onSuccess: clear,
      }),
  });

  return (
    <SelectionBar
      label={m.corpus_selection()}
      count={digests.length}
      countLabel={m.corpus_selection_count({ count: digests.length })}
      extra={
        selectAllMatching ? (
          <Button
            type="text"
            disabled={action.busy}
            onClick={selectAllMatching.onSelect}
            render={<ToolbarButton disabled={action.busy} />}
          >
            {m.corpus_select_matching({ count: selectAllMatching.count })}
          </Button>
        ) : undefined
      }
      actions={actions}
      onClear={clear}
    />
  );
}
