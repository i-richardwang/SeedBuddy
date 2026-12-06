import {
  type TrainingOverrides,
  type TrainingParameters,
  trainingOverridesSchema,
} from "../../domain/training/parameters";
import { m } from "../../paraglide/messages";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { InputNumber } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";
import { unsetParameterLabel } from "./labels";
import { PARAMETER_FIELDS, type ParameterField } from "./parameter-fields";

interface TrainingParametersFormProps {
  parameters: TrainingParameters;
  overrides: TrainingOverrides;
  onChange: (value: TrainingOverrides) => void;
  disabled: boolean;
}

const BASIC_FIELDS = PARAMETER_FIELDS.filter((field) => !field.advanced);

const ADVANCED_FIELDS = PARAMETER_FIELDS.filter((field) => field.advanced);

export function TrainingParametersForm(props: TrainingParametersFormProps) {
  return (
    <>
      <ParametersGroup
        {...props}
        title={m.training_parameters_group()}
        fields={BASIC_FIELDS}
        collapsible
        defaultOpen
      />
      <ParametersGroup
        {...props}
        title={m.training_advanced_parameters()}
        fields={ADVANCED_FIELDS}
        collapsible
        defaultOpen={false}
      />
    </>
  );
}

function ParametersGroup({
  parameters,
  overrides,
  onChange,
  disabled,
  title,
  collapsible,
  defaultOpen,
  fields,
}: TrainingParametersFormProps & {
  title: string;
  collapsible?: boolean;
  defaultOpen?: boolean;
  fields: ParameterField[];
}) {
  const errors = trainingOverridesSchema.safeParse(overrides).error?.issues;
  const adjusted = fields.some((field) => overrides[field.key] !== undefined);
  return (
    <Form.Group
      title={title}
      collapsible={collapsible}
      defaultOpen={defaultOpen}
      extra={
        adjusted ? (
          <Button
            size="small"
            type="text"
            disabled={disabled}
            onClick={() => {
              const next = { ...overrides };
              for (const field of fields) delete next[field.key];
              onChange(next);
            }}
          >
            {m.training_restore_preset()}
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-4 mobile:grid-cols-2">
        {fields.map((field) => (
          <Form.Field
            key={field.key}
            label={field.label()}
            desc={field.help?.()}
          >
            <InputNumber
              value={
                field.key in overrides
                  ? (overrides[field.key] ?? null)
                  : (parameters[field.key] ?? null)
              }
              placeholder={unsetParameterLabel(field.key)}
              min={field.min}
              max={field.max}
              step={field.step}
              format={{ maximumFractionDigits: 5 }}
              disabled={disabled}
              onChange={(value) => {
                const next = { ...overrides };
                if (
                  value === null &&
                  (field.key === "tile" || field.key === "nbs") &&
                  parameters[field.key] !== undefined
                )
                  next[field.key] = null;
                else if (value === null || value === parameters[field.key])
                  delete next[field.key];
                else next[field.key] = value;
                onChange(next);
              }}
            />
            {errors?.some((issue) => issue.path[0] === field.key) && (
              <Text type="error" size="xs">
                {field.key === "imgsz" || field.key === "tile"
                  ? m.training_size_step()
                  : m.training_value_invalid()}
              </Text>
            )}
          </Form.Field>
        ))}
      </div>
    </Form.Group>
  );
}
