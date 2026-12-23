import { describe, expect, test } from "bun:test";

import type {
  UnitPage,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import { recordsSummary } from "../../domain/experiments/summary";
import { updateUnit } from "../experiments/design";
import { database } from "../infra/db/client";
import {
  createExperiment,
  INOCULATED,
  observedTwice,
  unitsOf,
} from "../testing/experiments";
import { registerTrainedVersion, trainedVersion } from "../testing/models";
import { experimentPage } from "./experiment-page";
import { experimentRecordsDetail } from "./experiment-records-detail";
import { versionOptions } from "./model-options";

const PAGE = { treatment: null, page: 1, pageSize: 50 };

type Read = Awaited<ReturnType<typeof experimentPage>>;

function shown(page: Read): Exclude<Read, null | { instead: unknown }> {
  if (!page || "instead" in page) throw new Error("No view shown");
  return page;
}

async function unitsPage(
  experimentId: string,
  units: Partial<UnitPageRequest>,
): Promise<UnitPage> {
  const { view } = shown(
    await experimentPage(experimentId, {
      tab: "units",
      units: { ...PAGE, ...units },
    }),
  );
  if (view.tab !== "units") throw new Error("No page of units");
  return view.units;
}

describe("the experiment's page", () => {
  test("frames the design and every observation by their counts alone", async () => {
    const { experiment, first, second, version } =
      await observedTwice("Page frame");
    const page = await experimentPage(experiment.id, { tab: "treatments" });
    expect(shown(page).view).toEqual({ tab: "treatments" });
    const frame = shown(page).frame;
    expect(frame.treatments.map(({ name, units }) => [name, units])).toEqual([
      ["A", 3],
      ["B", 2],
    ]);
    expect(frame.hasRecords).toBe(true);
    expect(frame.treatments.map((t) => t.hasRecords)).toEqual([true, true]);
    expect(frame.progress).toMatchObject({ photographs: 3, waiting: 2 });
    const day = (id: string) =>
      frame.observations.find((observation) => observation.id === id);
    expect(day(first.id)).toMatchObject({
      manualCoverage: null,
      photographed: 3,
      available: 5,
      vacant: 2,
    });
    expect(day(second.id)).toMatchObject({
      manualCoverage: [...version.classes].sort(),
      photographed: 0,
      available: 4,
      vacant: 4,
    });
  });

  test("reads a page of rows cut from the units in the experiment's order", async () => {
    const { experiment, units, first, second } =
      await observedTwice("Page rows");
    const rows = await unitsPage(experiment.id, { pageSize: 2, page: 2 });
    expect(rows).toMatchObject({ total: 5, page: 2, pageSize: 2, pages: 3 });
    expect(rows.rows.map(({ unit }) => unit.code)).toEqual(["A-3", "B-1"]);
    const [a3, b1] = rows.rows;
    expect(a3!.cells.map((cell) => cell.observation)).toEqual([
      first.id,
      second.id,
    ]);
    expect(a3!.cells[1]!.reading).toMatchObject({ source: "manual" });
    expect(b1!.cells[0]!.image).toMatchObject({ state: "pending" });

    const a1 = (await unitsPage(experiment.id, { pageSize: 2 })).rows[0]!;
    expect(a1.unit.id).toBe(units.get("A-1")!);
    expect(a1.cells[0]).toMatchObject({
      reading: { count: 4, source: "detection" },
      image: { state: "analyzed" },
    });
  });

  test("orders codes by their numbers across pages", async () => {
    const experiment = await createExperiment({
      name: "Page order",
      inoculatedOn: INOCULATED,
      treatments: [{ name: "T1", replicates: 11 }],
    });
    const codes = async (page: number) =>
      (await unitsPage(experiment.id, { pageSize: 3, page })).rows.map(
        ({ unit }) => unit.code,
      );
    expect(await codes(1)).toEqual(["T1-1", "T1-2", "T1-3"]);
    expect(await codes(4)).toEqual(["T1-10", "T1-11"]);
  });

  test("cuts every unit onto one page even where codes order alike", async () => {
    const experiment = await createExperiment({
      name: "Page ties",
      inoculatedOn: INOCULATED,
      treatments: [{ name: "T1", replicates: 3 }],
    });
    const units = await unitsOf(experiment.id);
    const [treatment] = (await experimentRecordsDetail(experiment.id))!
      .treatments;
    await updateUnit({
      experiment: experiment.id,
      unit: units.get("T1-2")!,
      code: "T1-01",
      treatment: treatment!.id,
    });
    const ids: string[] = [];
    for (const page of [1, 2, 3]) {
      const { rows } = await unitsPage(experiment.id, { pageSize: 1, page });
      ids.push(...rows.map(({ unit }) => unit.id));
    }
    // Natural-sort ties (`T1-01` vs `T1-1`) break by unit id for total ordering.
    const tied = [units.get("T1-1")!, units.get("T1-2")!].sort();
    expect(ids).toEqual([...tied, units.get("T1-3")!]);
  });

  test("narrows to one treatment", async () => {
    const { experiment } = await observedTwice("Page narrowed");
    const records = await experimentRecordsDetail(experiment.id);
    const b = records!.treatments.find((item) => item.name === "B")!.id;
    const page = await unitsPage(experiment.id, {
      treatment: b,
      page: 2,
      pageSize: 1,
    });
    expect(page).toMatchObject({ treatment: b, total: 2, pages: 2 });
    expect(page.rows.map(({ unit }) => unit.code)).toEqual(["B-2"]);
  });

  test("filters units by query before server pagination and escapes LIKE wildcards", async () => {
    const { experiment } = await observedTwice("Page searched");
    // Unfiltered pageSize 2 places B-2 on page 3; searching finds it on page 1.
    const matched = await unitsPage(experiment.id, {
      query: "b-2",
      page: 1,
      pageSize: 2,
    });
    expect(matched).toMatchObject({
      query: "b-2",
      total: 1,
      page: 1,
      pages: 1,
    });
    expect(matched.rows.map(({ unit }) => unit.code)).toEqual(["B-2"]);

    // Matching by treatment name returns all units of that treatment before paginating.
    const byTreatment = await unitsPage(experiment.id, {
      query: "B",
      page: 1,
      pageSize: 1,
    });
    expect(byTreatment).toMatchObject({ total: 2, page: 1, pages: 2 });
    expect(byTreatment.rows.map(({ unit }) => unit.code)).toEqual(["B-1"]);

    // Wildcards in the search query are treated as literal characters.
    const wildcard = await unitsPage(experiment.id, {
      query: "%",
      page: 1,
      pageSize: 2,
    });
    expect(wildcard).toMatchObject({ total: 0, page: 1, pages: 1, rows: [] });
  });

  test("shows every unit for a treatment the experiment does not have", async () => {
    const { experiment } = await observedTwice("Page gone");
    const page = await experimentPage(experiment.id, {
      tab: "units",
      units: { ...PAGE, page: 3, treatment: crypto.randomUUID() },
    });
    expect(page).toEqual({ instead: PAGE });
  });

  test("the summary tab holds the summary of every unit's records", async () => {
    const { experiment } = await observedTwice("Page summary");
    const page = await experimentPage(experiment.id, { tab: "summary" });
    const records = await experimentRecordsDetail(experiment.id);
    expect(shown(page).view).toEqual({
      tab: "summary",
      summary: recordsSummary(records!),
    });
  });

  test("is nothing for an unknown experiment", async () => {
    expect(
      await experimentPage(crypto.randomUUID(), { tab: "treatments" }),
    ).toBeNull();
  });
});

test("version choices show newest first and break timestamp ties by descending ID", async () => {
  const first = await trainedVersion("exp-option-order");
  const next = await registerTrainedVersion(
    first.modelId,
    "a",
    "image",
    "2027-01-01T00:00:00Z",
  );
  const tie = await registerTrainedVersion(
    first.modelId,
    "z",
    "image",
    "2027-01-01T00:00:00Z",
  );
  expect(await versionOptions(first.modelId, await database())).toEqual(
    [tie, next, first].map(({ id }) => ({ id })),
  );
});
