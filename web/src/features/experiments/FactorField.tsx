import { type FocusEvent, useRef, useState } from "react";

import type { TreatmentFactor } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";

const EMPTY_FACTOR: TreatmentFactor = { name: "", level: "", unit: "" };

export function incompleteFactor(factor: TreatmentFactor) {
  const { name, level, unit } = factor;
  return (
    Boolean(name.trim() || level.trim() || unit.trim()) &&
    (!name.trim() || !level.trim())
  );
}

export function submittedFactor(
  factor: TreatmentFactor,
): TreatmentFactor | null {
  const name = factor.name.trim();
  const level = factor.level.trim();
  const unit = factor.unit.trim();
  if (!name && !level && !unit) return null;
  return { name, level, unit };
}

export function FactorField({
  disabled,
  factor,
  onChange,
  showValidation = false,
}: {
  disabled: boolean;
  factor: TreatmentFactor;
  onChange: (factor: TreatmentFactor) => void;
  showValidation?: boolean;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const [touched, setTouched] = useState(false);
  const hasValue = submittedFactor(factor) !== null;
  if (touched && !hasValue) setTouched(false);
  const showError = (showValidation || touched) && incompleteFactor(factor);
  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    if (hasValue && !groupRef.current?.contains(event.relatedTarget))
      setTouched(true);
  };
  return (
    <div ref={groupRef} className="contents">
      <Form.Field label={m.treatment_factor_label()}>
        <Input
          aria-invalid={showError && !factor.name.trim() ? true : undefined}
          onBlur={handleBlur}
          disabled={disabled}
          placeholder={m.treatment_factor_placeholder()}
          value={factor.name}
          onValueChange={(name) => onChange({ ...factor, name })}
        />
      </Form.Field>
      <Form.Field label={m.treatment_level_label()}>
        <Input
          aria-invalid={showError && !factor.level.trim() ? true : undefined}
          onBlur={handleBlur}
          disabled={disabled}
          placeholder={m.treatment_level_placeholder()}
          value={factor.level}
          onValueChange={(level) => onChange({ ...factor, level })}
        />
      </Form.Field>
      <Form.Field label={m.treatment_unit_label()}>
        <Input
          onBlur={handleBlur}
          disabled={disabled}
          placeholder={m.treatment_unit_placeholder()}
          value={factor.unit}
          onValueChange={(unit) => onChange({ ...factor, unit })}
        />
      </Form.Field>
      {showError && (
        <Text size="xs" type="error" role="alert" className="col-span-full">
          {m.factor_incomplete()}
        </Text>
      )}
    </div>
  );
}

export function factorDraft(factor: TreatmentFactor | null): TreatmentFactor {
  return factor ?? EMPTY_FACTOR;
}
