import { useState } from "react";

import {
  RESOURCE_ID_PATTERN,
  resourceIdSchema,
} from "../../domain/identifiers/schema";
import type { ModelArea } from "../../domain/models/area";
import { createModel } from "../../functions/models";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Input, TextArea } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";
import { ModelAreaField } from "./ModelAreaField";

const FORM_ID = "model";

function classList(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function deriveSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 128);
}

export function NewModelDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={open}>
      {(afterClose) => (
        <NewModelSession
          open={open}
          onClose={onClose}
          afterClose={afterClose}
        />
      )}
    </DialogSession>
  );
}

function NewModelSession({
  open,
  onClose,
  afterClose,
}: {
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [classes, setClasses] = useState("");
  const [instructions, setInstructions] = useState("");
  const [area, setArea] = useState<ModelArea>("image");

  const parsedClasses = classList(classes);
  const idValid = resourceIdSchema.safeParse(id).success;
  const canSubmit = Boolean(name.trim()) && idValid && parsedClasses.length > 0;

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.model_new()}
      okText={m.create_action()}
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={!canSubmit}
    >
      <ModelForm
        name={name}
        onNameChange={(next) => {
          setName(next);
          if (!idEdited) setId(deriveSlug(next));
        }}
        id={id}
        idValid={idValid}
        onIdChange={(next) => {
          setIdEdited(true);
          setId(next);
        }}
        classes={classes}
        onClassesChange={setClasses}
        instructions={instructions}
        onInstructionsChange={setInstructions}
        area={area}
        onAreaChange={setArea}
        canSubmit={canSubmit}
        parsedClasses={parsedClasses}
        action={action}
        onDone={onClose}
      />
    </FormDialog>
  );
}

function ModelForm({
  name,
  onNameChange,
  id,
  idValid,
  onIdChange,
  classes,
  onClassesChange,
  instructions,
  onInstructionsChange,
  area,
  onAreaChange,
  canSubmit,
  parsedClasses,
  action: { busy, error, run },
  onDone,
}: {
  name: string;
  onNameChange: (value: string) => void;
  id: string;
  idValid: boolean;
  onIdChange: (value: string) => void;
  classes: string;
  onClassesChange: (value: string) => void;
  instructions: string;
  onInstructionsChange: (value: string) => void;
  area: ModelArea;
  onAreaChange: (value: ModelArea) => void;
  canSubmit: boolean;
  parsedClasses: string[];
  action: AsyncAction;
  onDone: () => void;
}) {
  const submit = () => {
    if (!canSubmit) return;
    void run(
      () =>
        createModel({
          data: {
            id,
            name: name.trim(),
            classes: parsedClasses,
            area,
            annotation: { instructions },
          },
        }),
      m.model_not_created(),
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
      <Text size="xs" type="tertiary">
        {m.model_fixed_identity()}
      </Text>
      {error ? <Alert type="error" {...error} /> : null}
      <Form.Field label={m.name_label({ kind: "thing" })} required>
        <Input
          value={name}
          onValueChange={onNameChange}
          disabled={busy}
          autoFocus
        />
      </Form.Field>
      <Form.Field label={m.model_id_label()} desc={m.model_id_hint()} required>
        <Input
          value={id}
          onValueChange={onIdChange}
          placeholder={m.model_id_placeholder()}
          pattern={RESOURCE_ID_PATTERN}
          disabled={busy}
        />
        {id.length > 0 && !idValid ? (
          <Text size="xs" type="error">
            {m.model_id_invalid()}
          </Text>
        ) : null}
      </Form.Field>
      <Form.Field
        label={m.model_classes_label()}
        desc={m.model_classes_hint()}
        required
      >
        <TextArea
          rows={3}
          value={classes}
          onChange={(event) => onClassesChange(event.currentTarget.value)}
          placeholder={m.model_classes_placeholder()}
          disabled={busy}
        />
      </Form.Field>
      <ModelAreaField value={area} onChange={onAreaChange} disabled={busy} />
      <Form.Group
        collapsible
        defaultOpen={false}
        title={m.model_annotation_label()}
      >
        <Form.Field label={m.model_annotation_label()} labelHidden>
          <TextArea
            rows={4}
            value={instructions}
            onChange={(event) =>
              onInstructionsChange(event.currentTarget.value)
            }
            placeholder={m.model_annotation_placeholder()}
            disabled={busy}
          />
        </Form.Field>
      </Form.Group>
    </Form>
  );
}
