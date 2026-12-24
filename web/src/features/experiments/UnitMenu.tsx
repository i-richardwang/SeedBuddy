import {
  Divide,
  FolderPlus,
  ImageMinus,
  ImageUp,
  Pencil,
  PencilLine,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { ModelTag } from "../../domain/corpus/schema";
import type {
  Denominator,
  ExperimentObservationImageDetail,
  Unit,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import {
  removeObservationImage,
  removeUnit,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Checkbox } from "../../ui/kit/Checkbox";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Flexbox } from "../../ui/kit/Flex";
import { toast } from "../../ui/kit/Toast";
import { AddSamplesDialog } from "../corpus/AddSamplesDialog";
import {
  denominatorSetting,
  UnitDenominatorDialog,
} from "./UnitDenominatorDialog";
import { UnitDialog } from "./UnitDialog";
import { UnitPhotoDialog } from "./UnitPhotoDialog";
import { unitTableSearch } from "./unit-table";

type Action = "replace" | "edit" | "denominator" | "corpus";

export function UnitMenu({
  experiment,
  unit,
  treatments,
  observations,
  denominators,
  canRemove,
  image,
  tags,
  table,
  hasManual = false,
  onManualCount,
  disabled = false,
  extraItems = [],
}: {
  experiment: Experiment;
  unit: Unit;
  treatments: Treatment[];
  observations: ExperimentObservation[];
  /** What each day would give as the unit's denominator. */
  denominators: ReadonlyMap<string, Denominator>;
  canRemove: boolean;
  image: ExperimentObservationImageDetail | null;
  tags: ModelTag[];
  table: UnitPageRequest;
  hasManual?: boolean;
  onManualCount?: () => void;
  /** Holds the menu while the workbench saves or decides. */
  disabled?: boolean;
  /** Workbench actions folded into this menu; they lead, divided from the unit's own items. */
  extraItems?: DropdownItem[];
}) {
  const confirmDestructive = useConfirmDestructive();
  const navigateAfterWrite = useNavigateAfterWrite();
  const [open, setOpen] = useState<Action | null>(null);
  const close = () => setOpen(null);

  const items: DropdownItem[] =
    extraItems.length > 0 ? [...extraItems, { type: "divider" }] : [];
  if (image) {
    items.push({
      key: "replace",
      icon: ImageUp,
      label: m.unit_menu_replace(),
      onClick: () => setOpen("replace"),
    });
    items.push({
      key: "corpus",
      icon: FolderPlus,
      label: m.corpus_add_menu_item(),
      onClick: () => setOpen("corpus"),
    });
  }
  if (onManualCount) {
    items.push({
      key: "manual",
      icon: PencilLine,
      label: hasManual
        ? m.unit_manual_edit_menu()
        : m.observation_menu_manual_readings(),
      onClick: onManualCount,
    });
  }
  items.push({
    key: "edit",
    icon: Pencil,
    label: m.unit_menu_edit(),
    onClick: () => setOpen("edit"),
  });
  const denominator = denominatorSetting(experiment.measurement, observations);
  if (denominator && denominator.unavailable === null) {
    items.push({
      key: "denominator",
      icon: Divide,
      label: denominator.menu,
      onClick: () => setOpen("denominator"),
    });
  }
  if (image || canRemove) items.push({ type: "divider" });
  if (image) {
    items.push({
      key: "unassign",
      icon: ImageMinus,
      danger: true,
      label: m.unit_menu_unmatch(),
      onClick: () => {
        let returnToInbox = true;
        confirmDestructive({
          title: m.unit_unmatch_title({
            file: image.review.filename,
            code: unit.code,
          }),
          content: (
            <Flexbox gap={12}>
              <p>{m.unit_unmatch_note()}</p>
              <ReturnToInbox
                onChange={(value) => {
                  returnToInbox = value;
                }}
              />
            </Flexbox>
          ),
          confirmLabel: m.unit_unmatch(),
          failure: m.unit_photo_not_unmatched(),
          onConfirm: async () => {
            await removeObservationImage({
              data: { ...image.ref, returnToInbox },
            });
          },
          onSuccess: () => toast.success(m.unit_photo_unmatched()),
        });
      },
    });
  }
  if (canRemove) {
    items.push({
      key: "delete",
      icon: Trash2,
      danger: true,
      label: m.unit_menu_delete(),
      onClick: () =>
        confirmDestructive({
          title: m.item_delete_title({ name: unit.code }),
          confirmLabel: m.unit_delete(),
          failure: m.unit_not_deleted(),
          onConfirm: async () => {
            await removeUnit({
              data: { experiment: experiment.id, unit: unit.id },
            });
          },
          onSuccess: async () => {
            toast.success(m.item_deleted({ name: unit.code }));
            await navigateAfterWrite({
              to: "/experiments/$experiment",
              params: { experiment: experiment.id },
              search: unitTableSearch(table),
            });
          },
          invalidate: false,
        }),
    });
  }

  return (
    <>
      <PageMenu
        variant="header"
        disabled={disabled}
        label={m.item_actions({ name: unit.code })}
        items={items}
      />

      <UnitDialog
        experiment={experiment.id}
        unit={unit}
        treatments={treatments}
        open={open === "edit"}
        onClose={close}
      />

      <UnitDenominatorDialog
        experiment={experiment}
        choice={{ units: [unit] }}
        observations={observations}
        days={denominators}
        open={open === "denominator"}
        onClose={close}
        onDone={close}
      />

      {image ? (
        <>
          <UnitPhotoDialog
            experiment={experiment.id}
            observation={image.observation.id}
            unit={unit.id}
            photo={{
              digest: image.review.ref.digest,
              filename: image.review.filename,
            }}
            open={open === "replace"}
            onClose={close}
          />
          <AddSamplesDialog
            model={image.model.id}
            open={open === "corpus"}
            images={[image.ref]}
            tags={tags}
            onClose={close}
          />
        </>
      ) : null}
    </>
  );
}

function ReturnToInbox({ onChange }: { onChange: (value: boolean) => void }) {
  const [checked, setChecked] = useState(true);
  return (
    <Checkbox
      checked={checked}
      onChange={(value) => {
        setChecked(value);
        onChange(value);
      }}
    >
      {m.unit_return_inbox()}
    </Checkbox>
  );
}
