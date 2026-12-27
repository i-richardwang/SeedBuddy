import { Copy, Settings2, Trash2 } from "lucide-react";
import { useState } from "react";

import type { ModelArea } from "../../domain/models/area";
import { SEED_DETECTOR_MODEL_ID } from "../../domain/models/builtins";
import {
  MODEL_RECORD_KINDS,
  type ModelRecords,
} from "../../domain/models/contracts";
import type { Model } from "../../domain/models/schema";
import { removeModel, updateModelSettings } from "../../functions/models";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Form } from "../../ui/kit/Form";
import { InputNumber, TextArea } from "../../ui/kit/Input";
import { toast } from "../../ui/kit/Toast";
import { modelName } from "../../ui/model-names";
import { ClassesField } from "./ClassesField";
import { ModelAreaField } from "./ModelAreaField";

const FORM_ID = "model-settings";

export function ModelMenu({
  model,
  records,
}: {
  model: Model;
  records: ModelRecords;
}) {
  const confirmDestructive = useConfirmDestructive();
  const navigateAfterWrite = useNavigateAfterWrite();
  const [editing, setEditing] = useState(false);
  const name = modelName(model);
  const canDelete =
    model.id !== SEED_DETECTOR_MODEL_ID &&
    MODEL_RECORD_KINDS.every((kind) => records[kind] === 0);

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(model.id);
      toast.success(m.model_id_copied());
    } catch {
      toast.error(m.ui_text_not_copied());
    }
  };

  const items: DropdownItem[] = [
    {
      key: "settings",
      icon: Settings2,
      label: m.model_menu_settings(),
      onClick: () => setEditing(true),
    },
    {
      key: "copy-id",
      icon: Copy,
      label: m.model_copy_id(),
      onClick: () => void copyId(),
    },
  ];
  if (model.id !== SEED_DETECTOR_MODEL_ID) {
    items.push(
      { type: "divider" },
      {
        key: "delete",
        danger: true,
        disabled: !canDelete,
        icon: Trash2,
        label: m.model_menu_delete(),
        onClick: () =>
          confirmDestructive({
            title: m.item_delete_title({ name }),
            confirmLabel: m.delete_action(),
            failure: m.model_not_deleted(),
            onConfirm: async () => {
              await removeModel({ data: { model: model.id } });
            },
            onSuccess: async () => {
              toast.success(m.item_deleted({ name }));
              await navigateAfterWrite({ to: "/models" });
            },
            invalidate: false,
          }),
      },
    );
  }

  return (
    <>
      <PageMenu label={m.item_actions({ name })} items={items} />
      <ModelSettingsDialog
        model={model}
        open={editing}
        onClose={() => setEditing(false)}
      />
    </>
  );
}

function ModelSettingsDialog(props: {
  model: Model;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <ModelSettingsDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function ModelSettingsDialogSession({
  model,
  open,
  onClose,
  afterClose,
}: {
  model: Model;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction();
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.model_settings_title({ name: modelName(model) })}
      okText={m.save_action()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <ModelSettingsForm model={model} action={action} onDone={onClose} />
    </FormDialog>
  );
}

function ModelSettingsForm({
  model,
  action: { busy, run },
  onDone,
}: {
  model: Model;
  action: AsyncAction;
  onDone: () => void;
}) {
  const [tiling, setTiling] = useState(model.annotation);
  const [instructions, setInstructions] = useState(
    model.annotation.instructions,
  );
  const [numeratorClasses, setNumeratorClasses] = useState(
    model.numeratorClasses,
  );
  const [denominatorClasses, setDenominatorClasses] = useState(
    model.denominatorClasses,
  );
  const [area, setArea] = useState<ModelArea>(model.area);

  const submit = () => {
    void run(
      () =>
        updateModelSettings({
          data: {
            model: model.id,
            numeratorClasses,
            denominatorClasses,
            area,
            annotation: { ...tiling, instructions },
          },
        }),
      m.model_settings_not_saved(),
      {
        onSuccess: onDone,
      },
    );
  };

  return (
    <Form
      id={FORM_ID}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Form.Field label={m.model_annotation_label()}>
        <TextArea
          rows={8}
          value={instructions}
          onChange={(event) => setInstructions(event.currentTarget.value)}
          placeholder={m.model_annotation_placeholder()}
          disabled={busy}
          autoFocus
        />
      </Form.Field>
      <ClassesField
        label={m.model_numerator_classes_label()}
        desc={m.model_numerator_classes_description()}
        disabled={busy}
        model={model}
        value={numeratorClasses}
        onChange={setNumeratorClasses}
      />
      <ClassesField
        label={m.model_denominator_classes_label()}
        desc={m.model_denominator_classes_description()}
        disabled={busy}
        model={model}
        value={denominatorClasses}
        onChange={setDenominatorClasses}
      />
      <Form.Group collapsible title={m.model_tiling()}>
        {(["coreSize", "halo", "displayScale"] as const).map((key) => (
          <Form.Field
            key={key}
            label={
              {
                coreSize: m.model_core(),
                halo: m.model_halo(),
                displayScale: m.model_scale(),
              }[key]
            }
          >
            <InputNumber
              value={tiling[key]}
              min={key === "halo" ? 0 : key === "coreSize" ? 16 : 1}
              max={
                key === "displayScale"
                  ? 4
                  : key === "halo"
                    ? tiling.coreSize
                    : 2048
              }
              step={1}
              disabled={busy}
              onChange={(value) => {
                if (value === null) return;
                setTiling((current) =>
                  key === "coreSize"
                    ? {
                        ...current,
                        coreSize: value,
                        halo: Math.min(current.halo, value),
                      }
                    : { ...current, [key]: value },
                );
              }}
            />
          </Form.Field>
        ))}
      </Form.Group>
      <ModelAreaField future value={area} onChange={setArea} disabled={busy} />
    </Form>
  );
}
