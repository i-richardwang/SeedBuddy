import { expect, test } from "bun:test";

import { publishRelease, recordCultureEvents } from "../experiments/public";
import { signInAs } from "../testing/auth";
import { enterCounts, observedTwice, recordsOf } from "../testing/experiments";
import { experimentPage } from "./experiment-page";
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
    await enterCounts(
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
  const { treatments, units: all } = await recordsOf(experiment.id);
  const summary = (await experimentSummaryDetail(experiment.id))!;
  for (const treatment of treatments)
    for (const day of [first, second]) {
      const evidence = (await treatmentEvidence({
        experiment: experiment.id,
        release: null,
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
    release: null,
    treatment: home,
    observation: second.id,
  }))!;
  const of = (id: string) => evidence.units.find(({ unit }) => unit.id === id)!;
  expect(of(counted)).toMatchObject({
    cell: {
      manual: { number: 2, recordedBy: author.name },
      reading: { source: "manual" },
    },
  });
  expect(of(out)).toMatchObject({
    cell: {
      manual: null,
      exclusion: { reason: "event", event: { type: "contaminated" } },
    },
  });
  expect(evidence.composition.count).toMatchObject({
    previousObservation: first.id,
    left: [{ unit: { id: out }, absence: { reason: "excluded" } }],
  });
});

test("there is no evidence for a treatment or a day the experiment does not have", async () => {
  const { experiment, second } = await observedTwice("Evidence of nothing");
  const { treatments } = await recordsOf(experiment.id);
  const ref = {
    experiment: experiment.id,
    release: null,
    treatment: treatments[0]!.id,
    observation: second.id,
  };
  expect(await treatmentEvidence(ref)).not.toBeNull();
  for (const key of [
    "experiment",
    "release",
    "treatment",
    "observation",
  ] as const)
    expect(
      await treatmentEvidence({ ...ref, [key]: crypto.randomUUID() }),
      key,
    ).toBeNull();
});

test("evidence says which result it belongs to, so a page can tell that it is behind", async () => {
  const { experiment, units, second, version } =
    await observedTwice("Evidence context");
  const page = await experimentPage(experiment.id, { tab: "summary" });
  if (!page || "instead" in page || page.view.tab !== "summary")
    throw new Error("The summary tab was not read");
  const { fingerprint } = page.view;
  const { treatments } = await recordsOf(experiment.id);
  const read = async (release: string | null = null) =>
    (await treatmentEvidence({
      experiment: experiment.id,
      release,
      treatment: treatments[0]!.id,
      observation: second.id,
    }))!;
  const release = await publishRelease({
    experiment: experiment.id,
    label: "Kept",
    note: "",
  });
  expect(await read()).toMatchObject({ release: null, fingerprint });
  const kept = await read(release.id);
  expect(kept.release).toEqual(release);

  const enter = (count: number) =>
    enterCounts({
      experiment: experiment.id,
      observation: second.id,
      readings: [
        {
          unit: units.get("A-1")!,
          tally: Object.fromEntries(
            version.classes.map((name) => [name, count]),
          ),
        },
      ],
    });
  await enter(1);
  const once = await read();
  expect(once.fingerprint).not.toBe(fingerprint);
  // A count corrected and put back reads as it did, from another revision than the page showed.
  await enter(2);
  await enter(1);
  const again = await read();
  expect(again.summary).toEqual(once.summary);
  expect(again.fingerprint).not.toBe(once.fingerprint);
  expect((await read()).fingerprint).toBe(again.fingerprint);
  expect(await read(release.id)).toEqual(kept);
});
