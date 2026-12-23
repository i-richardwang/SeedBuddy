import { useId } from "react";

import {
  BASELINE_MODES,
  MAX_INITIAL_COUNT,
} from "../../domain/experiments/measurement";
import { m } from "../../paraglide/messages";
import { Block } from "../../ui/kit/Block";
import { Form } from "../../ui/kit/Form";
import { InputNumber } from "../../ui/kit/Input";
import { OptionRow } from "../../ui/kit/OptionRow";
import { Text } from "../../ui/kit/Text";
import { ClassesField } from "../models/ClassesField";
import {
  baselineModeDescription,
  baselineModeLabel,
  measurementFormula,
} from "./labels";
import type { ModelOption } from "./ModelField";
import { draftedMeasurement, type MeasurementDraft } from "./measurement-draft";

export function MeasurementFields({
  disabled,
  model,
  value,
  onChange,
}: {
  disabled: boolean;
  model: ModelOption;
  value: MeasurementDraft;
  onChange: (patch: Partial<MeasurementDraft>) => void;
}) {
  const name = useId();
  const { baselineMode } = value;
  const drafted = draftedMeasurement(value, model);
  const visible = baselineMode === "same_day";
  return (
    <Form.Group title={m.measurement_label()}>
      <Form.Field
        fieldset
        label={m.measurement_denominator_label()}
        hint={drafted ? measurementFormula(drafted, model.id) : undefined}
      >
        <Block
          variant="outlined"
          padding={0}
          className="w-full divide-y divide-border-secondary overflow-hidden"
        >
          {BASELINE_MODES.map((mode) => (
            <OptionRow
              key={mode}
              name={name}
              checked={mode === baselineMode}
              disabled={disabled}
              onSelect={() => onChange({ baselineMode: mode })}
            >
              <span className="flex flex-col">
                <span>{baselineModeLabel(mode)}</span>
                <Text as="span" size="xs" type="tertiary">
                  {baselineModeDescription(mode)}
                </Text>
              </span>
            </OptionRow>
          ))}
        </Block>
      </Form.Field>
      {baselineMode === "fixed_count" ? (
        <Form.Field
          name="defaultInitialCount"
          label={m.measurement_initial_count()}
          required
          validate={(count) =>
            count === null || count === ""
              ? m.measurement_initial_count_required()
              : null
          }
        >
          <InputNumber
            className="w-32"
            min={1}
            max={MAX_INITIAL_COUNT}
            step={1}
            disabled={disabled}
            placeholder="50"
            value={value.defaultInitialCount}
            onChange={(defaultInitialCount) =>
              onChange({ defaultInitialCount })
            }
          />
        </Form.Field>
      ) : null}
      {model.classes.length > 1 ? (
        <Form.Group collapsible title={m.measurement_classes_group()}>
          <ClassesField
            label={m.measurement_numerator_label()}
            desc={m.measurement_numerator_description()}
            disabled={disabled}
            model={model}
            value={value.numeratorClasses}
            onChange={(numeratorClasses) => onChange({ numeratorClasses })}
          />
          {drafted && drafted.baselineMode !== "fixed_count" ? (
            <ClassesField
              label={m.measurement_denominator_classes_label()}
              disabled={disabled}
              model={model}
              value={drafted.denominatorClasses}
              held={visible ? value.numeratorClasses : undefined}
              onChange={(denominatorClasses) =>
                onChange({ denominatorClasses })
              }
            />
          ) : null}
        </Form.Group>
      ) : null}
    </Form.Group>
  );
}
