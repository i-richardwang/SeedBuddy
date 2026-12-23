import { useNavigate } from "@tanstack/react-router";
import {
  Camera,
  FolderPlus,
  Images,
  Pencil,
  PencilLine,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { ModelTag } from "../../domain/corpus/schema";
import type { ObservationFrame } from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import { getModelTags } from "../../functions/corpus";
import { removeObservation } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import type { ShownDialog } from "../../ui/hooks/useDialog";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { HelpTip } from "../../ui/kit/HelpTip";
import { TableHeadMenu } from "../../ui/kit/Table";
import { toast } from "../../ui/kit/Toast";
import { AddSamplesDialog } from "../corpus/AddSamplesDialog";
import { AddPhotosDialog } from "./AddPhotosDialog";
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
  observation,
  observations,
  treatments,
  treatment,
}: {
  experiment: Experiment;
  readOnly: boolean;
  observation: ObservationFrame;
  observations: readonly ExperimentObservation[];
  treatments: readonly Treatment[];
  treatment: string | null;
}) {
  const confirmDestructive = useConfirmDestructive();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const day = useLoadedDialog<DayReads>();
  const ref = { experiment: experiment.id, observation: observation.id };
  const name = observationLabel(observation);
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
      () => getModelTags({ data: { model: experiment.modelId } }),
      m.observation_not_loaded(),
    );

  const detailIcon = observation.note.trim() ? (
    <HelpTip
      size={12}
      label={m.observation_detail_label()}
      title={
        <span className="block max-w-xs whitespace-pre-wrap">
          {observation.note}
        </span>
      }
    />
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
      key: "capture",
      icon: Camera,
      label: m.capture_title(),
      onClick: () =>
        void navigate({
          to: "/experiments/$experiment/capture",
          params: { experiment: experiment.id },
          search: {
            observation: observation.id,
            treatment: treatment ?? undefined,
          },
        }),
    });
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
      label: m.corpus_add_menu_item(),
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
                data: ref,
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
          aria-label={m.item_actions({ name })}
          items={items}
          busy={day.loading}
        >
          {name}
        </TableHeadMenu>
      </span>

      {day.last ? (
        <ObservationDayDialog
          experiment={experiment}
          observation={observation}
          treatments={treatments}
          dialog={day.last}
          open={day.open}
          onClose={day.close}
        />
      ) : null}

      <ObservationDialog
        experiment={experiment.id}
        inoculatedOn={experiment.inoculatedOn}
        observation={observation}
        observations={observations}
        open={editing}
        onClose={() => setEditing(false)}
      />
    </>
  );
}

function ObservationDayDialog({
  experiment,
  observation,
  treatments,
  dialog,
  open,
  onClose,
}: {
  experiment: Experiment;
  observation: ExperimentObservation;
  treatments: readonly Treatment[];
  dialog: ShownDialog<DayReads>;
  open: boolean;
  onClose: () => void;
}) {
  switch (dialog.key) {
    case "images":
      return (
        <AddPhotosDialog
          experiment={experiment.id}
          observation={observation}
          placing={dialog.value}
          open={open}
          onClose={onClose}
        />
      );
    case "readings":
      return (
        <EnterManualReadingsDialog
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
          model={experiment.modelId}
          open={open}
          images={{ experiment: experiment.id, observation: observation.id }}
          tags={dialog.value}
          onClose={onClose}
        />
      );
  }
}
