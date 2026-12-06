import {
  FolderPlus,
  Images,
  Info,
  Pencil,
  PencilLine,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { ModelTag } from "../../domain/corpus/schema";
import type { ObservationFrame } from "../../domain/experiments/read-model";
import type {
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import type { Model } from "../../domain/models/schema";
import { getModelTags } from "../../functions/corpus";
import { removeObservation } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import type { ShownDialog } from "../../ui/hooks/useDialog";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Icon } from "../../ui/kit/Icon";
import { TableHeadMenu } from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { Tooltip } from "../../ui/kit/Tooltip";
import { AddSamplesDialog } from "../corpus/AddSamplesDialog";
import { AddPhotosDialog } from "./AddPhotosDialog";
import { observationQuestion } from "./copy";
import {
  EnterManualReadingsDialog,
  type ManualEntry,
  readManualEntry,
} from "./EnterManualReadingsDialog";
import { observationLabel } from "./labels";
import { ObservationDialog } from "./ObservationDialog";
import { type PhotoPlacing, readPhotoPlacing } from "./observation-photos";

type DayReads = {
  images: PhotoPlacing;
  readings: ManualEntry;
  corpus: ModelTag[];
};

export function ObservationMenu({
  experiment,
  readOnly,
  inoculatedOn,
  observation,
  observations,
  treatments,
  treatment,
  model,
}: {
  experiment: string;
  readOnly: boolean;
  inoculatedOn: string;
  observation: ObservationFrame;
  observations: readonly ExperimentObservation[];
  treatments: readonly Treatment[];
  treatment: string | null;
  model: Model;
}) {
  const confirmDestructive = useConfirmDestructive();
  const [editing, setEditing] = useState(false);
  const day = useLoadedDialog<DayReads>();
  const ref = { experiment, observation: observation.id };
  const name = observationLabel(observation);
  const question = observationQuestion(observation, model);
  const addPhotos = () =>
    day.show("images", () => readPhotoPlacing(ref), m.observation_not_loaded());
  // Only offered when observation.available > 0, so treatments is non-empty.
  const enterCounts = () =>
    day.show(
      "readings",
      () => readManualEntry(ref, treatment ?? treatments[0]!.id),
      m.observation_not_loaded(),
    );
  const addToCorpus = () =>
    day.show(
      "corpus",
      () => getModelTags({ data: { model: model.id } }),
      m.observation_not_loaded(),
    );

  const hasDetail = Boolean(question || observation.note.trim());
  const detailIcon = hasDetail ? (
    <Tooltip
      title={
        <span className="flex max-w-xs flex-col gap-1 whitespace-pre-wrap">
          {question ? (
            <span>
              {m.observation_counted_classes_label()}: {question}
            </span>
          ) : null}
          {observation.note.trim() ? <span>{observation.note}</span> : null}
        </span>
      }
    >
      <Text
        as="span"
        type="tertiary"
        className="inline-flex shrink-0 items-center"
      >
        <Icon icon={Info} size={12} />
      </Text>
    </Tooltip>
  ) : null;

  if (readOnly) {
    return (
      <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap">
        {detailIcon}
        <span>{name}</span>
      </span>
    );
  }
  const items: DropdownItem[] = [];
  if (observation.available > 0) {
    items.push({
      key: "images",
      icon: Images,
      label: m.observation_menu_add_photos(),
      onClick: addPhotos,
    });
    items.push({
      key: "readings",
      icon: PencilLine,
      label: m.observation_menu_manual_readings(),
      onClick: enterCounts,
    });
  }
  if (observation.photographed > 0) {
    items.push({
      key: "corpus",
      icon: FolderPlus,
      label: m.corpus_add_menu(),
      onClick: addToCorpus,
    });
  }
  items.push({
    key: "edit",
    icon: Pencil,
    label: m.observation_menu_edit(),
    onClick: () => setEditing(true),
  });
  if (!observation.hasRecords) {
    items.push(
      { type: "divider" },
      {
        key: "delete",
        icon: Trash2,
        danger: true,
        label: m.observation_menu_delete(),
        onClick: () =>
          confirmDestructive({
            title: m.item_delete_title({ name }),
            confirmLabel: m.observation_delete(),
            failure: m.observation_not_deleted(),
            onConfirm: async () => {
              await removeObservation({
                data: { experiment, observation: observation.id },
              });
            },
            onSuccess: () => {
              toast.success(m.item_deleted({ name }));
            },
          }),
      },
    );
  }

  return (
    <>
      <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap">
        {detailIcon}
        <TableHeadMenu
          aria-label={m.item_actions({
            name: question
              ? m.observation_heading({ day: name, question })
              : name,
          })}
          items={items}
          busy={day.loading}
        >
          {name}
        </TableHeadMenu>
      </span>

      {day.last ? (
        <ObservationDayDialog
          model={model.id}
          experiment={experiment}
          observation={observation}
          treatments={treatments}
          dialog={day.last}
          open={day.open}
          onClose={day.close}
        />
      ) : null}

      <ObservationDialog
        experiment={experiment}
        inoculatedOn={inoculatedOn}
        model={model}
        observation={observation}
        observations={observations}
        open={editing}
        onClose={() => setEditing(false)}
      />
    </>
  );
}

function ObservationDayDialog({
  model,
  experiment,
  observation,
  treatments,
  dialog,
  open,
  onClose,
}: {
  experiment: string;
  observation: ExperimentObservation;
  treatments: readonly Treatment[];
  model: string;
  dialog: ShownDialog<DayReads>;
  open: boolean;
  onClose: () => void;
}) {
  switch (dialog.key) {
    case "images":
      return (
        <AddPhotosDialog
          experiment={experiment}
          observation={observation}
          placing={dialog.value}
          open={open}
          onClose={onClose}
        />
      );
    case "readings":
      return (
        <EnterManualReadingsDialog
          modelId={model}
          experiment={experiment}
          observation={observation}
          treatments={treatments}
          entry={dialog.value}
          open={open}
          onClose={onClose}
        />
      );
    case "corpus":
      return (
        <AddSamplesDialog
          model={model}
          open={open}
          images={{ experiment, observation: observation.id }}
          tags={dialog.value}
          onClose={onClose}
        />
      );
  }
}
