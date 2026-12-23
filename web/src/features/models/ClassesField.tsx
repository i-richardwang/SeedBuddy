import type { Model } from "../../domain/models/schema";
import { CheckboxGroup } from "../../ui/kit/Checkbox";
import { Form } from "../../ui/kit/Form";
import { ClassLabel } from "../annotation/ClassLabel";

/** At least one of a model's classes, in the model's order. */
export function ClassesField({
  label,
  desc,
  disabled,
  model,
  value,
  held = [],
  onChange,
}: {
  label: string;
  desc?: string;
  disabled: boolean;
  model: Pick<Model, "classes" | "id">;
  value: readonly string[];
  /** Classes of `value` that another choice requires. */
  held?: readonly string[];
  onChange: (classes: string[]) => void;
}) {
  if (model.classes.length < 2) return null;
  return (
    <Form.Field label={label} desc={desc} required fieldset>
      <CheckboxGroup
        disabled={disabled}
        value={[...value]}
        options={model.classes.map((name) => ({
          value: name,
          label: (
            <ClassLabel
              modelId={model.id}
              classes={model.classes}
              name={name}
            />
          ),
          disabled:
            held.includes(name) || (value.length === 1 && value[0] === name),
        }))}
        onChange={(next) =>
          onChange(model.classes.filter((name) => next.includes(name)))
        }
      />
    </Form.Field>
  );
}
