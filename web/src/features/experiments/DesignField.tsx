import { Plus, SlidersHorizontal, X } from "lucide-react";
import { useRef, useState } from "react";

import { replicateCodes } from "../../domain/experiments/naming";
import type {
  TreatmentDesignInput,
  TreatmentFactor,
} from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Button } from "../../ui/kit/Button";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";
import {
  FactorField,
  factorDraft,
  incompleteFactor,
  submittedFactor,
} from "./FactorField";
import { DEFAULT_REPLICATES, ReplicatesInput } from "./ReplicatesField";
import { TreatmentDot } from "./TreatmentDot";

export type DesignRow = {
  id: number;
  name: string;
  replicates: number;
  factor: TreatmentFactor;
};

function emptyRow(id: number): DesignRow {
  return {
    id,
    factor: factorDraft(null),
    name: "",
    replicates: DEFAULT_REPLICATES,
  };
}

export function initialDesign(): DesignRow[] {
  return [emptyRow(0)];
}

const MAX_TREATMENTS = 50;

export function incompleteDesign(rows: DesignRow[]) {
  return rows.some(
    (row) =>
      incompleteFactor(row.factor) ||
      (!row.name.trim() && submittedFactor(row.factor) !== null),
  );
}

export function submittedDesign(rows: DesignRow[]): TreatmentDesignInput[] {
  return rows
    .map(({ name, replicates, factor }) => ({
      name: name.trim(),
      replicates,
      factor: submittedFactor(factor),
    }))
    .filter((row) => row.name !== "");
}

export function DesignField({
  disabled,
  rows,
  onChange,
  showValidation = false,
}: {
  disabled: boolean;
  rows: DesignRow[];
  onChange: (rows: DesignRow[]) => void;
  showValidation?: boolean;
}) {
  const nextRowId = useRef(Math.max(...rows.map((row) => row.id)) + 1);
  const [showFactors, setShowFactors] = useState(() =>
    rows.some((row) => submittedFactor(row.factor) !== null),
  );
  const firstName = rows.find((row) => row.name.trim())?.name.trim();
  const example = firstName ?? m.treatment_name_placeholder();
  const update = (index: number, row: Partial<DesignRow>) =>
    onChange(
      rows.map((item, at) => (at === index ? { ...item, ...row } : item)),
    );
  const factorsVisible =
    showFactors || rows.some((row) => incompleteFactor(row.factor));

  return (
    <Form.Group
      title={m.experiment_design_label()}
      description={m.experiment_design_hint({
        example: replicateCodes(example, 1, [])[0]!,
      })}
      extra={
        <Button
          type="text"
          size="small"
          icon={SlidersHorizontal}
          disabled={disabled}
          onClick={() => setShowFactors((current) => !current)}
        >
          {factorsVisible
            ? m.experiment_design_hide_factors()
            : m.experiment_design_add_factors()}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col">
          <div className="grid grid-cols-[0.5rem_minmax(0,1fr)_7rem_2rem] items-center gap-2 border-b pb-2">
            <Text
              aria-hidden
              size="xs"
              type="secondary"
              className="col-start-2"
            >
              {m.name_label({ kind: "thing" })}
            </Text>
            <Text
              aria-hidden
              size="xs"
              type="secondary"
              className="col-start-3"
            >
              {m.treatment_replicates_label()}
            </Text>
          </div>
          <div className="flex flex-col divide-y">
            {rows.map((row, index) => {
              const removeLabel = m.experiment_design_remove_treatment({
                name: row.name || String(index + 1),
              });
              const missingName =
                showValidation &&
                !row.name.trim() &&
                submittedFactor(row.factor) !== null;
              return (
                <div
                  key={row.id}
                  className="flex flex-col gap-2 py-2 last:pb-0"
                >
                  <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2">
                    <TreatmentDot position={index + 1} />
                    <Input
                      aria-invalid={missingName || undefined}
                      aria-label={m.name_label({ kind: "thing" })}
                      disabled={disabled}
                      placeholder={m.treatment_name_placeholder()}
                      value={row.name}
                      onValueChange={(name) => update(index, { name })}
                    />
                    <ReplicatesInput
                      className="w-28"
                      disabled={disabled}
                      value={row.replicates}
                      onChange={(replicates) => update(index, { replicates })}
                    />
                    <ActionIcon
                      title={removeLabel}
                      icon={X}
                      size="middle"
                      disabled={disabled || rows.length === 1}
                      onClick={() =>
                        onChange(rows.filter((_, at) => at !== index))
                      }
                    />
                  </div>
                  {missingName ? (
                    <Text type="error" role="alert" size="xs" className="ps-4">
                      {m.treatment_name_required()}
                    </Text>
                  ) : null}
                  {factorsVisible ? (
                    <div className="grid gap-2 ps-4 mobile:grid-cols-3">
                      <FactorField
                        factor={row.factor}
                        disabled={disabled}
                        showValidation={showValidation}
                        onChange={(factor) => update(index, { factor })}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
        {showValidation && firstName === undefined ? (
          <Text type="error" role="alert" size="xs">
            {m.experiment_design_required()}
          </Text>
        ) : null}
        <Button
          type="dashed"
          block
          icon={Plus}
          disabled={disabled || rows.length >= MAX_TREATMENTS}
          onClick={() => onChange([...rows, emptyRow(nextRowId.current++)])}
        >
          {m.experiment_design_add_treatment()}
        </Button>
      </div>
    </Form.Group>
  );
}
