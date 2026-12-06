import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";

import type { TreatmentFrame } from "../../domain/experiments/read-model";
import { formatFactor } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Button } from "../../ui/kit/Button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { TreatmentDialog } from "./TreatmentDialog";
import { TreatmentMenu } from "./TreatmentMenu";
import { TreatmentName } from "./TreatmentName";

export function TreatmentsTable({
  experiment,
  treatments,
  readOnly,
}: {
  experiment: string;
  readOnly: boolean;
  treatments: readonly TreatmentFrame[];
}) {
  const [adding, setAdding] = useState(false);
  const totalUnits = treatments.reduce((sum, item) => sum + item.units, 0);
  return (
    <>
      <Table
        aria-label={m.treatments_label()}
        narrow="cards"
        toolbar={
          !readOnly ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <Text as="span" size="xs" type="secondary">
                {m.treatments_toolbar_summary({
                  treatments: treatments.length,
                  units: totalUnits,
                })}
              </Text>
              <Button size="small" icon={Plus} onClick={() => setAdding(true)}>
                {m.treatment_new()}
              </Button>
            </div>
          ) : undefined
        }
      >
        <TableHeader>
          <tr>
            <TableHead className="min-w-44">{m.treatment_label()}</TableHead>
            <TableHead className="min-w-32">
              {m.treatment_factor_label()}
            </TableHead>
            <TableHead className="min-w-48">{m.note_label()}</TableHead>
            <TableHead className="w-24" numeric>
              {m.units_label()}
            </TableHead>
            {!readOnly ? (
              <TableHead className="w-12">
                <span className="sr-only">{m.column_actions()}</span>
              </TableHead>
            ) : null}
          </tr>
        </TableHeader>
        <TableBody>
          {treatments.map((treatment) => {
            const factor = formatFactor(treatment.factor);
            const unitsLink = {
              to: "/experiments/$experiment" as const,
              params: { experiment },
              search: { tab: "units" as const, treatment: treatment.id },
            };
            return (
              <TableRow key={treatment.id} clickable>
                <TableCell cellSlot="title">
                  <TextLink
                    className="block max-w-64"
                    render={<Link {...unitsLink} />}
                  >
                    <TreatmentName treatment={treatment} />
                  </TextLink>
                </TableCell>
                <TableCell
                  cellLabel={m.treatment_factor_label()}
                  className="whitespace-nowrap"
                >
                  {factor || <Absent />}
                </TableCell>
                <TableCell cellLabel={m.note_label()}>
                  {treatment.note ? (
                    <OverflowTooltip title={treatment.note}>
                      <span className="line-clamp-2 max-w-md">
                        {treatment.note}
                      </span>
                    </OverflowTooltip>
                  ) : (
                    <Absent />
                  )}
                </TableCell>
                <TableCell cellLabel={m.units_label()} numeric>
                  <TextLink render={<Link {...unitsLink} />}>
                    {formatCount(treatment.units)}
                  </TextLink>
                </TableCell>
                {!readOnly ? (
                  <TableCell cellSlot="actions" className="text-end">
                    <TreatmentMenu
                      experiment={experiment}
                      treatment={treatment}
                      deletable={treatments.length > 1 && !treatment.hasRecords}
                    />
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <TreatmentDialog
        experiment={experiment}
        treatment={null}
        open={adding}
        onClose={() => setAdding(false)}
      />
    </>
  );
}
