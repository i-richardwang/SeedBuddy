import { describe, expect, test } from "bun:test";

import type { ModelTag } from "../../domain/corpus/schema";
import type { CultureEventsResult } from "../../domain/experiments/culture-events";
import type {
  ExperimentSheetDetail,
  ExperimentSummary,
  SheetCell,
  Unit,
  UnitRowOverview,
} from "../../domain/experiments/read-model";
import type {
  ReleaseSheet,
  ResultRelease,
} from "../../domain/experiments/releases";
import type {
  Experiment,
  ExperimentObservation,
  ManualReading,
} from "../../domain/experiments/schema";
import { rowCell } from "../../domain/experiments/testing";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import type { TrainingRun } from "../../domain/training/schema";
import type { TrainingWorkerOverview } from "../../domain/workers/read-model";
import { storeAnnotation } from "../annotations/documents";
import { createModel } from "../models/public";
import { signInAs } from "../testing/auth";
import {
  createExperiment,
  observeImagesForModel,
} from "../testing/experiments";
import { imageDigest, storeTexts } from "../testing/images";
import {
  registerTrainedVersion,
  seedVersion,
  trainedVersion,
} from "../testing/models";
import { recipe, trainer, trainingModel } from "../testing/training";
import { TEST_HARDWARE } from "../testing/workers";
import { enrollWorker } from "../workers/public";
import { type AgentCallResult, executeAgentOperation } from "./execution";
import { agentOperations, describeAgentOperations } from "./operations";
import { failure } from "./testing";

const account = (await signInAs("member")).user.id;

function output(result: AgentCallResult): unknown {
  if (!result.ok) throw new Error(`Operation failed: ${result.message}`);
  return result.output;
}

async function readSheet(
  experiment: string,
  page: Record<string, unknown> = {},
): Promise<ExperimentSheetDetail> {
  return output(
    await executeAgentOperation(
      "get-experiment",
      { experiment, ...page },
      account,
    ),
  ) as ExperimentSheetDetail;
}

function unitsOn(sheet: ExperimentSheetDetail): Unit[] {
  return sheet.units.rows.map((row) => row.unit);
}

function cellsOf(sheet: ExperimentSheetDetail): SheetCell[] {
  return sheet.units.rows.flatMap((row) => row.cells);
}

function cellOf(
  sheet: ExperimentSheetDetail,
  unit: string,
  observation: string,
): SheetCell {
  return rowCell(sheet.units.rows, unit, observation);
}

describe("agent operations", () => {
  test("every operation describes itself with schemas and behavior hints", () => {
    const described = describeAgentOperations();
    expect(described.map(({ name }) => name)).toEqual([
      ...agentOperations.keys(),
    ]);
    for (const { description, kind, input, output } of described) {
      expect(description.length).toBeGreaterThan(0);
      expect(input).toMatchObject({ type: "object" });
      expect(output).toBeDefined();
      expect(["query", "command"]).toContain(kind);
    }
  });

  test("behavior hints classify every operation explicitly", () => {
    const readOnly = new Set([
      "list-experiments",
      "get-experiment",
      "get-experiment-summary",
      "get-unit",
      "list-experiment-releases",
      "get-experiment-release",
      "compare-experiment-results",
      "preview-model-version-impact",
      "list-model-samples",
      "list-model-sample-sources",
      "find-images",
      "list-model-tags",
      "list-models",
      "list-model-versions",
      "list-training-workers",
      "list-training-runs",
      "get-training-run",
      "get-inference-task",
    ]);
    const additive = new Set([
      "create-experiment",
      "create-experiment-release",
      "create-treatment",
      "add-replicates",
      "create-observation",
      "assign-images-to-observation",
      "record-culture-events",
      "create-model-tag",
      "tag-model-samples",
      "add-model-samples",
      "create-model",
      "prepare-model-upload",
      "register-model-upload",
      "restore-model-version",
      "import-training-record",
      "start-training-run",
    ]);
    const destructive = new Set([
      "archive-experiment",
      "unarchive-experiment",
      "set-experiment-version-pin",
      "update-experiment",
      "delete-experiment",
      "update-treatment",
      "delete-treatment",
      "update-unit",
      "move-units",
      "set-unit-baselines",
      "set-unit-initial-counts",
      "delete-unit",
      "update-observation",
      "delete-observation",
      "unassign-observation-image",
      "retry-observation-image-analysis",
      "mark-image-unclear",
      "clear-image-unclear",
      "enter-manual-readings",
      "delete-culture-event",
      "rename-model-tag",
      "delete-model-tag",
      "untag-model-samples",
      "set-sample-split",
      "remove-model-samples",
      "set-model-sample-source",
      "update-model-settings",
      "delete-model",
      "use-model-version",
      "retire-model-version",
      "control-training-run",
      "retry-inference-task",
    ]);
    expect([...readOnly, ...additive, ...destructive].sort()).toEqual(
      [...agentOperations.keys()].sort(),
    );

    for (const [name, entry] of agentOperations) {
      if (readOnly.has(name)) {
        expect(entry).toMatchObject({ kind: "query", destructive: false });
      } else if (additive.has(name)) {
        expect(entry).toMatchObject({ kind: "command", destructive: false });
      } else {
        expect(destructive.has(name)).toBe(true);
        expect(entry).toMatchObject({ kind: "command", destructive: true });
      }
    }
  });

  test("operations drive a data-entry workflow end to end", async () => {
    const version = await seedVersion();
    const experiment = output(
      await executeAgentOperation(
        "create-experiment",
        {
          model: version.modelId,
          name: "Agent entry",
          inoculatedOn: "2026-08-01",
          treatments: [{ name: "T1", replicates: 2 }],
        },
        account,
      ),
    ) as Experiment;

    const duplicate = await executeAgentOperation(
      "create-treatment",
      {
        experiment: experiment.id,
        name: "T1",
        replicates: 1,
      },
      account,
    );
    expect(failure(duplicate).code).toBe("conflict");

    const observation = output(
      await executeAgentOperation(
        "create-observation",
        {
          experiment: experiment.id,
          observedOn: "2026-08-15",
        },
        account,
      ),
    ) as ExperimentObservation;
    expect(observation.observedOn).toBe("2026-08-15");

    const sheet = await readSheet(experiment.id);
    expect(sheet.treatments.map(({ name }) => name)).toContain("T1");
    expect(sheet.units.rows).toHaveLength(2);
    expect(cellsOf(sheet)).toHaveLength(2);
    expect(
      cellsOf(sheet).every((cell) => cell.observation === observation.id),
    ).toBe(true);
    expect(cellsOf(sheet)[0]).toMatchObject({
      reading: null,
      exclusion: null,
      image: null,
      manual: null,
    });

    const summaries = output(
      await executeAgentOperation("list-experiments", {}, account),
    ) as { experiment: { id: string } }[];
    expect(summaries.map((summary) => summary.experiment.id)).toContain(
      experiment.id,
    );
  });

  test("a release is frozen, listed and read back after the experiment moves on", async () => {
    const version = await seedVersion();
    const run = async (name: string, input: Record<string, unknown>) =>
      output(await executeAgentOperation(name, input, account));
    const experiment = (await run("create-experiment", {
      model: version.modelId,
      name: "Agent release",
      inoculatedOn: "2026-08-01",
      treatments: [{ name: "T1", replicates: 2 }],
    })) as Experiment;
    const release = (label: string) =>
      executeAgentOperation(
        "create-experiment-release",
        { experiment: experiment.id, label },
        account,
      );
    expect(failure(await release("Too early")).code).toBe("conflict");

    const day = (await run("create-observation", {
      experiment: experiment.id,
      observedOn: "2026-08-15",
    })) as ExperimentObservation;
    const [unit] = unitsOn(await readSheet(experiment.id));
    const enter = async (each: number, seen: Record<string, unknown>) =>
      executeAgentOperation(
        "enter-manual-readings",
        {
          experiment: experiment.id,
          observation: day.id,
          readings: [
            {
              unit: unit!.id,
              tally: Object.fromEntries(
                SEED_DETECTOR.classes.map((name) => [name, each]),
              ),
              ...seen,
            },
          ],
        },
        account,
      );
    const [first] = output(
      await enter(3, { expectedRevisionId: null }),
    ) as ManualReading[];
    const published = output(await release("Mid-term")) as ResultRelease;
    expect(published).toMatchObject({ version: 1, note: "" });

    // An agent has to name the count it replaces, and hears which unit has moved on.
    const omitted = failure(await enter(4, {}));
    expect(omitted.code).toBe("invalid_request");
    expect(omitted.message).toContain("expectedRevisionId");
    const refused = failure(await enter(4, { expectedRevisionId: null }));
    expect(refused.code).toBe("conflict");
    expect(refused.message).toContain(`${unit!.code} (${unit!.id})`);
    expect((await enter(4, { expectedRevisionId: first!.revisionId })).ok).toBe(
      true,
    );

    expect(
      await run("list-experiment-releases", { experiment: experiment.id }),
    ).toEqual([published]);
    const frozen = (await run("get-experiment-release", {
      experiment: experiment.id,
      release: published.id,
      pageSize: 1,
    })) as ReleaseSheet;
    expect(frozen.release).toEqual(published);
    expect(frozen.units).toMatchObject({ total: 2, pages: 2 });
    expect(frozen.units.rows[0]!.cells[0]!.manual).toMatchObject({
      revisionId: first!.revisionId,
    });
    expect(frozen.summary.cells[0]!.count).toMatchObject({ n: 1, mean: 3 });

    const compare = (after: string | null) =>
      run("compare-experiment-results", {
        experiment: experiment.id,
        before: published.id,
        after,
      });
    expect(await compare(published.id)).toMatchObject({
      same: true,
      totals: { cells: 0, evidence: 0 },
      conditions: [],
      statistics: [],
      cells: [],
    });
    expect(await compare(null)).toMatchObject({
      same: false,
      totals: { cells: 1, evidence: 0 },
      statistics: [{ before: { count: { mean: 3 } } }],
      cells: [
        {
          unit: { id: unit!.id },
          kinds: expect.arrayContaining(["count", "manual"]),
          before: { count: 3 },
          after: { count: 4 },
        },
      ],
    });
    expect(
      failure(
        await executeAgentOperation(
          "get-experiment-release",
          { experiment: experiment.id, release: crypto.randomUUID() },
          account,
        ),
      ).code,
    ).toBe("not_found");
  });

  test("a version's effect is previewed before it is chosen, and changes nothing", async () => {
    const first = await trainedVersion("agent-impact");
    const candidate = await registerTrainedVersion(first.modelId, "next");
    const experiment = await createExperiment({
      model: first.modelId,
      name: "Agent impact",
      inoculatedOn: "2026-08-01",
    });
    const preview = (version: string) =>
      executeAgentOperation(
        "preview-model-version-impact",
        { model: first.modelId, version },
        account,
      );
    expect(output(await preview(candidate.id))).toEqual({
      followingExperiments: [
        {
          id: experiment.id,
          name: "Agent impact",
          coverage: { previewed: 0, total: 0 },
          missingClasses: [],
          preview: null,
        },
      ],
      unaffectedExperimentsCount: 0,
    });
    expect((await readSheet(experiment.id)).effectiveVersionId).toBe(first.id);
    expect(failure(await preview("nobody.none")).code).toBe("not_found");
  });

  test("culture events are recorded on units together, and the sheet says what they take out", async () => {
    const version = await seedVersion();
    const experiment = output(
      await executeAgentOperation(
        "create-experiment",
        {
          model: version.modelId,
          name: "Culture events",
          inoculatedOn: "2026-08-01",
          treatments: [{ name: "T1", replicates: 3 }],
        },
        account,
      ),
    ) as Experiment;
    const first = output(
      await executeAgentOperation(
        "create-observation",
        {
          experiment: experiment.id,
          observedOn: "2026-08-10",
        },
        account,
      ),
    ) as ExperimentObservation;
    const second = output(
      await executeAgentOperation(
        "create-observation",
        {
          experiment: experiment.id,
          observedOn: "2026-08-20",
        },
        account,
      ),
    ) as ExperimentObservation;
    const [lost, kept, spare] = unitsOn(await readSheet(experiment.id));

    const recorded = output(
      await executeAgentOperation(
        "record-culture-events",
        {
          experiment: experiment.id,
          units: [lost!.id, spare!.id],
          observation: first.id,
          type: "contaminated",
        },
        account,
      ),
    ) as CultureEventsResult;
    expect(recorded.passedOver).toEqual([]);
    const contaminated = recorded.recorded.map(({ event }) => event);
    expect(contaminated.map(({ type }) => type)).toEqual([
      "contaminated",
      "contaminated",
    ]);
    const harvest = output(
      await executeAgentOperation(
        "record-culture-events",
        {
          experiment: experiment.id,
          units: [kept!.id],
          observation: first.id,
          type: "harvested",
        },
        account,
      ),
    ) as CultureEventsResult;
    const harvested = harvest.recorded[0]!.event;
    expect(harvested.observation).toBe(first.id);

    const sheet = await readSheet(experiment.id);
    expect(cellOf(sheet, lost!.id, first.id).exclusion).toEqual({
      reason: "event",
      event: contaminated[0],
    });
    expect(cellOf(sheet, lost!.id, second.id).exclusion).toMatchObject({
      reason: "event",
    });
    expect(cellOf(sheet, kept!.id, first.id).exclusion).toBeNull();
    expect(cellOf(sheet, kept!.id, second.id).exclusion).toEqual({
      reason: "event",
      event: harvested,
    });

    output(
      await executeAgentOperation(
        "delete-culture-event",
        {
          experiment: experiment.id,
          event: contaminated[1]!.id,
        },
        account,
      ),
    );
    expect(
      cellOf(await readSheet(experiment.id), spare!.id, first.id).exclusion,
    ).toBeNull();
    expect(
      failure(
        await executeAgentOperation(
          "delete-observation",
          {
            experiment: experiment.id,
            observation: first.id,
          },
          account,
        ),
      ).code,
    ).toBe("conflict");

    const treatment = (await readSheet(experiment.id)).treatments[0]!;
    const select = (expected: number) =>
      executeAgentOperation(
        "record-culture-events",
        {
          experiment: experiment.id,
          units: { treatment: treatment.id, expected },
          observation: first.id,
          type: "contaminated",
        },
        account,
      );
    expect(failure(await select(2)).code).toBe("conflict");
    const every = output(await select(3)) as CultureEventsResult;
    expect(every.passedOver.map(({ code, reason }) => [code, reason])).toEqual([
      [lost!.code, "recorded"],
    ]);
  });

  test("counts taken by hand enter a day, outrank its photographs, and withdraw", async () => {
    const version = await seedVersion();
    const experiment = output(
      await executeAgentOperation(
        "create-experiment",
        {
          model: version.modelId,
          name: "Counted at the bench",
          inoculatedOn: "2026-08-01",
          measurement: {
            baselineMode: "fixed_count",
            numeratorClasses: ["germinated"],
            defaultInitialCount: 50,
          },
          treatments: [{ name: "T1", replicates: 2 }],
        },
        account,
      ),
    ) as Experiment;
    const [photo] = await storeTexts(["agent-counted"]);
    const units = unitsOn(await readSheet(experiment.id));
    const [photographed, counted] = units;
    const observation = output(
      await executeAgentOperation(
        "create-observation",
        {
          experiment: experiment.id,
          observedOn: "2026-08-15",
          images: [
            {
              unit: photographed!.id,
              digest: photo,
              filename: "dish-1.jpg",
              replaces: null,
            },
          ],
        },
        account,
      ),
    ) as ExperimentObservation;
    expect(observation.hasRecords).toBe(true);
    let sheet = await readSheet(experiment.id);
    expect(cellOf(sheet, photographed!.id, observation.id).image).toMatchObject(
      { digest: photo, filename: "dish-1.jpg" },
    );
    expect(cellOf(sheet, counted!.id, observation.id)).toMatchObject({
      reading: null,
      image: null,
      manual: null,
    });

    const entered = output(
      await executeAgentOperation(
        "enter-manual-readings",
        {
          experiment: experiment.id,
          observation: observation.id,
          readings: [
            {
              unit: photographed!.id,
              tally: { germinated: 9 },
              expectedRevisionId: null,
            },
            {
              unit: counted!.id,
              tally: { germinated: 7 },
              expectedRevisionId: null,
            },
          ],
        },
        account,
      ),
    ) as ManualReading[];
    const seen = entered.find(({ unit }) => unit === counted!.id)!.revisionId;
    const byUnit = ({ unit }: { unit: string }, other: { unit: string }) =>
      unit.localeCompare(other.unit);
    expect(
      entered.map(({ unit, tally }) => ({ unit, tally })).sort(byUnit),
    ).toEqual(
      [
        { unit: photographed!.id, tally: { germinated: 9 } },
        { unit: counted!.id, tally: { germinated: 7 } },
      ].sort(byUnit),
    );

    sheet = await readSheet(experiment.id);
    expect(cellOf(sheet, photographed!.id, observation.id)).toMatchObject({
      reading: { count: 9, source: "manual" },
      image: { digest: photo },
      manual: { tally: { germinated: 9 } },
    });
    expect(cellOf(sheet, counted!.id, observation.id)).toMatchObject({
      reading: { count: 7, source: "manual" },
      exclusion: null,
      rate: 0.14,
      image: null,
      manual: { tally: { germinated: 7 } },
    });
    expect(
      output(
        await executeAgentOperation(
          "set-unit-initial-counts",
          { experiment: experiment.id, units: [counted!.id], initialCount: 35 },
          account,
        ),
      ),
    ).toEqual({ units: 1 });
    sheet = await readSheet(experiment.id);
    expect(cellOf(sheet, counted!.id, observation.id)).toMatchObject({
      denominator: { observation: null, count: 35, source: "fixed", gap: null },
      rate: 0.2,
    });
    expect(
      failure(
        await executeAgentOperation(
          "set-unit-baselines",
          {
            experiment: experiment.id,
            units: [counted!.id],
            observation: observation.id,
          },
          account,
        ),
      ).code,
    ).toBe("conflict");

    const row = output(
      await executeAgentOperation(
        "get-unit",
        {
          experiment: experiment.id,
          unit: counted!.id,
        },
        account,
      ),
    ) as UnitRowOverview;
    expect(row.unit.id).toBe(counted!.id);
    expect(row.treatment.name).toBe("T1");
    expect(row.cells).toHaveLength(1);
    expect(row.cells[0]!.reading).toEqual({
      count: 7,
      source: "manual",
    });

    expect(
      failure(
        await executeAgentOperation(
          "enter-manual-readings",
          {
            experiment: experiment.id,
            observation: observation.id,
            readings: [
              {
                unit: counted!.id,
                tally: { shoots: 1 },
                expectedRevisionId: seen,
              },
            ],
          },
          account,
        ),
      ).code,
    ).toBe("invalid_request");

    output(
      await executeAgentOperation(
        "enter-manual-readings",
        {
          experiment: experiment.id,
          observation: observation.id,
          readings: [
            { unit: counted!.id, tally: null, expectedRevisionId: seen },
          ],
        },
        account,
      ),
    );
    expect(
      cellOf(await readSheet(experiment.id), counted!.id, observation.id),
    ).toMatchObject({ reading: null, manual: null });
    expect(
      failure(
        await executeAgentOperation(
          "get-unit",
          {
            experiment: experiment.id,
            unit: crypto.randomUUID(),
          },
          account,
        ),
      ).code,
    ).toBe("not_found");
  });

  test("units move to another treatment together, keeping their codes", async () => {
    const experiment = output(
      await executeAgentOperation(
        "create-experiment",
        {
          model: "seed-detector",
          name: "Moved units",
          inoculatedOn: "2026-08-01",
          treatments: [
            { name: "A", replicates: 3 },
            { name: "B", replicates: 1 },
          ],
        },
        account,
      ),
    ) as Experiment;
    const sheet = await readSheet(experiment.id);
    const b = sheet.treatments.find(({ name }) => name === "B")!;
    const fromA = unitsOn(sheet).filter(({ treatment }) => treatment !== b.id);
    const moved = output(
      await executeAgentOperation(
        "move-units",
        {
          experiment: experiment.id,
          units: fromA.slice(0, 2).map(({ id }) => id),
          treatment: b.id,
        },
        account,
      ),
    ) as Unit[];
    expect(moved.map(({ treatment }) => treatment)).toEqual([b.id, b.id]);
    expect(moved.map(({ code }) => code)).toEqual(
      fromA.slice(0, 2).map(({ code }) => code),
    );
  });

  test("the sheet is read a page of units at a time, and the summary on its own", async () => {
    const experiment = output(
      await executeAgentOperation(
        "create-experiment",
        {
          model: "seed-detector",
          name: "Paged sheet",
          inoculatedOn: "2026-08-01",
          treatments: [
            { name: "A", replicates: 3 },
            { name: "B", replicates: 2 },
          ],
        },
        account,
      ),
    ) as Experiment;
    const b = (await readSheet(experiment.id)).treatments.find(
      ({ name }) => name === "B",
    )!;
    const narrowed = await readSheet(experiment.id, {
      treatment: b.id,
      page: 2,
      pageSize: 1,
    });
    expect(narrowed.units).toMatchObject({
      treatment: b.id,
      total: 2,
      page: 2,
      pageSize: 1,
      pages: 2,
    });
    expect(unitsOn(narrowed).map(({ code }) => code)).toEqual(["B-2"]);
    const past = await readSheet(experiment.id, { page: 4, pageSize: 2 });
    expect(past.units).toMatchObject({ page: 4, pages: 3, rows: [] });
    expect(
      failure(
        await executeAgentOperation(
          "get-experiment",
          {
            experiment: experiment.id,
            treatment: crypto.randomUUID(),
          },
          account,
        ),
      ).code,
    ).toBe("not_found");
    expect(
      failure(
        await executeAgentOperation(
          "get-experiment",
          {
            experiment: experiment.id,
            pageSize: 201,
          },
          account,
        ),
      ).code,
    ).toBe("invalid_request");

    const summary = output(
      await executeAgentOperation(
        "get-experiment-summary",
        {
          experiment: experiment.id,
        },
        account,
      ),
    ) as ExperimentSummary;
    expect(summary).toEqual({
      rateKind: "rate",
      unrated: [],
      cells: [],
    });
  });

  test("a photograph is marked unclear by digest, or as it is assigned", async () => {
    const version = await seedVersion();
    const experiment = output(
      await executeAgentOperation(
        "create-experiment",
        {
          model: version.modelId,
          name: "Agent unclear",
          inoculatedOn: "2026-08-01",
          treatments: [{ name: "T1", replicates: 2 }],
        },
        account,
      ),
    ) as Experiment;
    const observation = output(
      await executeAgentOperation(
        "create-observation",
        {
          experiment: experiment.id,
          observedOn: "2026-08-10",
        },
        account,
      ),
    ) as ExperimentObservation;
    const units = unitsOn(await readSheet(experiment.id));
    const [fogged, blurred] = await storeTexts(["agent-fogged", "agent-blur"]);
    output(
      await executeAgentOperation(
        "assign-images-to-observation",
        {
          experiment: experiment.id,
          observation: observation.id,
          images: [
            {
              unit: units[0]!.id,
              digest: fogged,
              filename: "fogged.jpg",
              replaces: null,
              unclear: true,
            },
            {
              unit: units[1]!.id,
              digest: blurred,
              filename: "blurred.jpg",
              replaces: null,
            },
          ],
        },
        account,
      ),
    );
    const again = failure(
      await executeAgentOperation(
        "assign-images-to-observation",
        {
          experiment: experiment.id,
          observation: observation.id,
          images: [
            {
              unit: units[0]!.id,
              digest: blurred,
              filename: "blurred.jpg",
              replaces: null,
            },
          ],
        },
        account,
      ),
    );
    expect(again.code).toBe("conflict");
    expect(again.message).toContain(`${units[0]!.code} (${units[0]!.id})`);
    const cells = async () =>
      new Map(
        cellsOf(await readSheet(experiment.id)).flatMap((cell) =>
          cell.image ? [[cell.image.digest, cell.image.unclear] as const] : [],
        ),
      );
    expect((await cells()).get(fogged!)).toBe(true);
    expect((await cells()).get(blurred!)).toBe(false);
    expect(experiment.countsUnclear).toBe(false);

    for (const marked of [true, false]) {
      expect(
        output(
          await executeAgentOperation(
            "mark-image-unclear",
            {
              digest: blurred,
            },
            account,
          ),
        ),
      ).toEqual({ digest: blurred, marked });
    }
    expect((await cells()).get(blurred!)).toBe(true);

    expect(
      output(
        await executeAgentOperation(
          "clear-image-unclear",
          { digest: fogged },
          account,
        ),
      ),
    ).toEqual({ digest: fogged, cleared: true });
    expect(
      output(
        await executeAgentOperation(
          "clear-image-unclear",
          { digest: fogged },
          account,
        ),
      ),
    ).toEqual({ digest: fogged, cleared: false });
    expect((await cells()).get(fogged!)).toBe(false);

    expect(
      failure(
        await executeAgentOperation(
          "mark-image-unclear",
          {
            digest: "f".repeat(64),
          },
          account,
        ),
      ).code,
    ).toBe("not_found");
    expect(
      failure(
        await executeAgentOperation(
          "mark-image-unclear",
          {
            digest: "not-a-digest",
          },
          account,
        ),
      ).code,
    ).toBe("invalid_request");
  });

  test("experiment images join and leave a modelId, keeping their reviews", async () => {
    const model = await createModel({
      id: "agent-dataset-task",
      name: "Agent dataset task",
      classes: ["shoot"],
    });
    const { images } = await observeImagesForModel(
      "Agent dataset images",
      ["agent-a", "agent-b", "agent-c"],
      model.id,
    );
    await storeAnnotation(
      { digest: await imageDigest("agent-b"), modelId: model.id },
      [],
      null,
      "reviewer",
      { kind: "save", complete: true },
    );

    const invoke = async (name: string, args: Record<string, unknown>) =>
      output(
        await executeAgentOperation(
          name,
          { model: model.id, ...args },
          account,
        ),
      );
    const tag = (await invoke("create-model-tag", {
      tagName: "Seedlings",
    })) as ModelTag;
    expect(
      await invoke("add-model-samples", { images, tagIds: [tag.id] }),
    ).toEqual({ added: 3, existing: 0 });
    expect(await invoke("add-model-samples", { images })).toEqual({
      added: 0,
      existing: 3,
    });
    const samples = (await invoke("list-model-samples", { tagId: tag.id })) as {
      digest: string;
      confirmed: boolean;
    }[];
    expect(samples.filter((s) => s.confirmed)).toHaveLength(1);
    const digests = samples.map((s) => s.digest);
    await invoke("set-sample-split", { digest: digests[0], split: "val" });
    await invoke("untag-model-samples", { tagId: tag.id, digests });
    expect(await invoke("list-model-samples", { tagId: tag.id })).toEqual([]);
    await invoke("tag-model-samples", { tagId: tag.id, digests });
    await invoke("rename-model-tag", { tagId: tag.id, tagName: "Winter" });
    expect(await invoke("list-model-tags", {})).toEqual([
      { id: tag.id, name: "Winter" },
    ]);
    await invoke("delete-model-tag", { tagId: tag.id });
    expect(await invoke("list-model-samples", {})).toHaveLength(3);
    expect(await invoke("remove-model-samples", { digests })).toEqual({
      removed: 3,
      absent: 0,
    });
  });

  test("training is sent to workers as the account the call acts for", async () => {
    const other = (await signInAs("member")).user.id;
    await enrollWorker("agent-laptop", account);
    await trainer("agent-laptop");
    const offered = async (user: string) =>
      (
        output(
          await executeAgentOperation("list-training-workers", {}, user),
        ) as TrainingWorkerOverview[]
      ).filter((worker) => worker.workerId === "agent-laptop");
    expect(await offered(account)).toEqual([
      {
        workerId: "agent-laptop",
        online: true,
        personal: true,
        hardware: TEST_HARDWARE,
      },
    ]);
    expect(await offered(other)).toEqual([]);

    const modelId = await trainingModel("agent-training");
    const start = (user: string) =>
      executeAgentOperation(
        "start-training-run",
        { model: modelId, recipe, targetWorkerId: "agent-laptop" },
        user,
      );
    expect(failure(await start(other)).code).toBe("conflict");
    const run = output(await start(account)) as TrainingRun;
    expect(run.targetWorkerId).toBe("agent-laptop");
    await executeAgentOperation(
      "control-training-run",
      {
        model: modelId,
        runId: run.id,
        attempt: run.attempt,
        control: { action: "cancel" },
      },
      account,
    );
    expect(run.recipe).toEqual(recipe);
    const startWith = (options: Record<string, unknown>) =>
      executeAgentOperation(
        "start-training-run",
        { model: modelId, targetWorkerId: null, ...options },
        account,
      );
    expect((await startWith({ recipe, preset: "standard" })).ok).toBe(false);
    expect((await startWith({ recipe, overrides: {} })).ok).toBe(false);
    const compiled = output(
      await startWith({ preset: "fast", overrides: { epochs: 8, erasing: 0 } }),
    ) as TrainingRun;
    expect(compiled.recipe.parameters).toMatchObject({
      epochs: 8,
      erasing: 0,
      imgsz: 640,
    });
    expect(compiled.recipe.parameters.tile).toBeUndefined();
    const getRun = async (runId: string) =>
      output(
        await executeAgentOperation("get-training-run", { runId }, account),
      );
    expect(await getRun(compiled.id)).toMatchObject({ preset: "fast" });
    expect(await getRun(run.id)).toMatchObject({ preset: null });
    output(
      await executeAgentOperation(
        "control-training-run",
        {
          model: modelId,
          runId: compiled.id,
          attempt: compiled.attempt,
          control: { action: "cancel" },
        },
        account,
      ),
    );
  });
});
