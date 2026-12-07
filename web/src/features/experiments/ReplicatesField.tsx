import { m } from "../../paraglide/messages";
import { Form } from "../../ui/kit/Form";
import { InputNumber } from "../../ui/kit/Input";

export const DEFAULT_REPLICATES = 3;

const MAX_REPLICATES = 200;

export function ReplicatesInput({
  disabled,
  value,
  onChange,
  className,
}: {
  disabled: boolean;
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  return (
    <InputNumber
      className={className}
      aria-label={m.treatment_replicates_label()}
      min={1}
      max={MAX_REPLICATES}
      disabled={disabled}
      value={value}
      onChange={(next) => {
        if (next !== null) onChange(next);
      }}
    />
  );
}

export function ReplicatesField(props: {
  disabled: boolean;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Form.Field label={m.treatment_replicates_label()} required>
      <ReplicatesInput {...props} />
    </Form.Field>
  );
}
