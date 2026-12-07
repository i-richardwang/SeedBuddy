import type { Treatment } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { Text } from "../../ui/kit/Text";
import { TreatmentName } from "./TreatmentName";

export function TreatmentField({
  currentId,
  disabled,
  treatments,
  value,
  onChange,
}: {
  currentId?: string;
  disabled: boolean;
  treatments: readonly Treatment[];
  value: string;
  onChange: (treatment: string) => void;
}) {
  return (
    <Form.Field label={m.treatment_label()} required>
      <Select
        disabled={disabled}
        options={treatments.map((treatment) => ({
          disabled: treatment.id === currentId,
          label:
            treatment.id === currentId ? (
              <span className="inline-flex min-w-0 items-center gap-2">
                <TreatmentName treatment={treatment} />
                <Text as="span" size="xs" type="tertiary" className="shrink-0">
                  {m.treatment_current_label()}
                </Text>
              </span>
            ) : (
              <TreatmentName treatment={treatment} />
            ),
          value: treatment.id,
        }))}
        value={value}
        onChange={onChange}
      />
    </Form.Field>
  );
}
