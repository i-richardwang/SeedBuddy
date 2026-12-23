import { expect, test } from "bun:test";

import {
  recordCultureEvents,
  recordManualReadings,
} from "../experiments/public";
import { signInAs } from "../testing/auth";
import { observedTwice } from "../testing/experiments";
import { experimentRecordsDetail } from "./experiment-records-detail";
import { experimentSummaryDetail } from "./experiment-summary-detail";
import { treatmentEvidence } from "./treatment-evidence";

test("a number's evidence is every unit of its treatment, and adds up to the summary", async () => {
  const { experiment, units, first, second, version } =
    await observedTwice("Evidence");
  const author = (await signInAs("member")).user;
  const [out] = [units.get("A-1")!];
  await recordCultureEvents({
    experiment: experiment.id,
    observation: second.id,
    units: [out],
    type: "contaminated",
  });
  const counted = units.get("A-2")!;
  for (const each of [6, 7])
    await recordManualReadings(
      {
        experiment: experiment.id,
        observation: second.id,
        readings: [
          {
            unit: counted,
            tally: Object.fromEntries(
              version.classes.map((name) => [name, each]),
            ),
          },
        ],
      },
      undefined,
      author.id,
    );
  const { treatments, units: all } = (await experimentRecordsDetail(
    experiment.id,
  ))!;
  const summary = (await experimentSummaryDetail(experiment.id))!;
  for (const treatment of treatments)
    for (const day of [first, second]) {
      const evidence = (await treatmentEvidence({
        experiment: experiment.id,
        treatment: treatment.id,
        observation: day.id,
      }))!;
      expect(evidence.summary).toEqual(
        summary.cells.find(
          (cell) =>
            cell.treatment === treatment.id && cell.observation === day.id,
        )!,
      );
      expect(evidence.units.map(({ unit }) => unit.id)).toEqual(
        all
          .filter((unit) => unit.treatment === treatment.id)
          .map(({ id }) => id),
      );
      expect(
        evidence.units.every(({ cell }) => cell.observation === day.id),
      ).toBe(true);
    }

  const home = all.find((unit) => unit.id === counted)!.treatment;
  const evidence = (await treatmentEvidence({
    experiment: experiment.id,
    treatment: home,
    observation: second.id,
  }))!;
  const of = (id: string) => evidence.units.find(({ unit }) => unit.id === id)!;
  expect(of(counted)).toMatchObject({
    manual: { number: 2, recordedBy: author.name },
    cell: { reading: { source: "manual" } },
  });
  expect(of(out)).toMatchObject({
    manual: null,
    cell: { exclusion: { reason: "event", event: { type: "contaminated" } } },
  });
  expect(evidence.composition.count).toMatchObject({
    previousObservation: first.id,
    left: [{ unit: { id: out }, absence: { reason: "excluded" } }],
  });
});

test("there is no evidence for a treatment or a day the experiment does not have", async () => {
  const { experiment, second } = await observedTwice("Evidence of nothing");
  const { treatments } = (await experimentRecordsDetail(experiment.id))!;
  const ref = {
    experiment: experiment.id,
    treatment: treatments[0]!.id,
    observation: second.id,
  };
  expect(await treatmentEvidence(ref)).not.toBeNull();
  for (const key of ["experiment", "treatment", "observation"] as const)
    expect(
      await treatmentEvidence({ ...ref, [key]: crypto.randomUUID() }),
      key,
    ).toBeNull();
});
