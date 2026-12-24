import { expect, test } from "bun:test";
import type { z } from "zod";

import { DEFAULT_UNIT_PAGE_SIZE } from "../../src/domain/experiments/schema";
import { Route as UnitRoute } from "../../src/routes/_workbench/experiments.$experiment.$unit";
import { Route as ExperimentRoute } from "../../src/routes/_workbench/experiments.$experiment.index";
import { Route as LongTableRoute } from "../../src/routes/experiments.$experiment.records[.]csv";
import { Route as ReleaseLongTableRoute } from "../../src/routes/experiments.$experiment.releases.$release.records[.]csv";
import { Route as ReleaseWorkbookRoute } from "../../src/routes/experiments.$experiment.releases.$release.workbook";
import { Route as WorkbookRoute } from "../../src/routes/experiments.$experiment.workbook";
import { publishRelease } from "../../src/server/experiments/public";
import { observedTwice } from "../../src/server/testing/experiments";
import { expectIsolatedRun } from "../isolated";
import { expectNotFound, type RouteLoader } from "./loader";

const EXPERIMENT_ID = "11111111-1111-4111-8111-111111111111";
const OBSERVATION_ID = "33333333-3333-4333-8333-333333333333";
const UNIT_ID = "22222222-2222-4222-8222-222222222222";
const TREATMENT_ID = "44444444-4444-4444-8444-444444444444";

test("experiment routes reject malformed resource identities as not found", async () => {
  await expectNotFound(ExperimentRoute.options.loader as RouteLoader, {
    experiment: "not-a-uuid",
  });
  await expectNotFound(UnitRoute.options.loader as RouteLoader, {
    experiment: "not-a-uuid",
    unit: UNIT_ID,
  });
  await expectNotFound(UnitRoute.options.loader as RouteLoader, {
    experiment: EXPERIMENT_ID,
    unit: "A1",
  });
});

const EXPORTS = [
  ["workbook", WorkbookRoute.options.server?.handlers, ".xlsx"],
  ["long table", LongTableRoute.options.server?.handlers, ".csv"],
] as const;

test.each(EXPORTS)(
  "the %s is a download named for its experiment, or nothing at an address that names none",
  async (_, handlers, extension) => {
    const { GET } = handlers as unknown as {
      GET: (context: { params: { experiment: string } }) => Promise<Response>;
    };
    const get = (experiment: string) => GET({ params: { experiment } });
    expect((await get("not-a-uuid")).status).toBe(404);
    expect((await get(EXPERIMENT_ID)).status).toBe(404);

    const { experiment } = await observedTwice(`Export ${extension}`);
    const file = await get(experiment.id);
    expect(file.status).toBe(200);
    expect(file.headers.get("Cache-Control")).toBe("no-store");
    expect(file.headers.get("Content-Disposition")).toContain(
      `filename="Export ${extension}${extension}"`,
    );
  },
);

const RELEASE_EXPORTS = [
  ["workbook", ReleaseWorkbookRoute.options.server?.handlers, ".xlsx"],
  ["long table", ReleaseLongTableRoute.options.server?.handlers, ".csv"],
] as const;

test.each(RELEASE_EXPORTS)(
  "the %s of a release is a download named for its version, found only under its own experiment",
  async (_, handlers, extension) => {
    const { GET } = handlers as unknown as {
      GET: (context: {
        params: { experiment: string; release: string };
      }) => Promise<Response>;
    };
    const get = (experiment: string, release: string) =>
      GET({ params: { experiment, release } });
    const { experiment } = await observedTwice(`Release ${extension}`);
    const other = await observedTwice(`Other release ${extension}`);
    const release = await publishRelease({
      experiment: experiment.id,
      label: "Submission",
      note: "",
    });
    for (const [of, id] of [
      ["not-a-uuid", release.id],
      [experiment.id, "1"],
      [experiment.id, EXPERIMENT_ID],
      [other.experiment.id, release.id],
    ] as const)
      expect((await get(of, id)).status).toBe(404);
    const file = await get(experiment.id, release.id);
    expect(file.status).toBe(200);
    expect(file.headers.get("Cache-Control")).toBe("no-store");
    expect(file.headers.get("Content-Disposition")).toContain(
      `filename="Release ${extension} v1${extension}"`,
    );
    if (extension === ".csv")
      expect(await file.text()).toContain(
        `,1,Submission,${release.createdAt}\r\n`,
      );
  },
);

test("the long table is UTF-8 text with a record for every unit on every observation", async () => {
  const { experiment, units } = await observedTwice("Long table");
  const { GET } = LongTableRoute.options.server!.handlers as unknown as {
    GET: (context: { params: { experiment: string } }) => Promise<Response>;
  };
  const file = await GET({ params: { experiment: experiment.id } });
  expect(file.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
  const bytes = new Uint8Array(await file.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const lines = new TextDecoder().decode(bytes).trimEnd().split("\r\n");
  expect(lines[0]).toStartWith("experiment_id,experiment_name,");
  expect(lines[0]).toEndWith(
    ",archived,release_version,release_label,released_at",
  );
  expect(lines).toHaveLength(1 + units.size * 2);
  expect(
    lines.slice(1).every((line) => line.startsWith(`${experiment.id},`)),
  ).toBe(true);
});

test("an observation the link cannot name falls back to the newest", () => {
  const search = UnitRoute.options.validateSearch as z.ZodType<{
    observation?: string;
  }>;
  expect(search.parse({ observation: "not-a-uuid" })).toMatchObject({
    observation: undefined,
  });
  expect(search.parse({ observation: OBSERVATION_ID })).toMatchObject({
    observation: OBSERVATION_ID,
  });
});

test("a unit keeps the size of the table's pages it was opened from", () => {
  const search = UnitRoute.options.validateSearch as z.ZodType<{
    size: number;
  }>;
  expect(search.parse({ size: 100 }).size).toBe(100);
  expect(search.parse({ size: 7 }).size).toBe(DEFAULT_UNIT_PAGE_SIZE);
  expect(search.parse({}).size).toBe(DEFAULT_UNIT_PAGE_SIZE);
});

test("an experiment's address it cannot read falls back to the defaults", () => {
  const search = ExperimentRoute.options.validateSearch as z.ZodType<{
    tab: string;
    page: number;
    size: number;
  }>;
  expect(search.parse({ tab: "summary", page: 3, size: 20 })).toMatchObject({
    tab: "summary",
    page: 3,
    size: 20,
  });
  expect(search.parse({ tab: "rows", page: 0, size: 7 })).toMatchObject({
    tab: "units",
    page: 1,
    size: DEFAULT_UNIT_PAGE_SIZE,
  });
});

test("loaders send an address they cannot show to the nearest they can", () =>
  expectIsolatedRun(
    "test/experiment-route-loaders.ts",
    [],
    "experiment route loaders redirect",
  ));

test("a unit's trail leads back to the page of the table that holds it", () => {
  const crumbs = UnitRoute.options.staticData!.crumbs!({
    loaderData: {
      experiment: { id: EXPERIMENT_ID, name: "Germination" },
      unit: { code: "T2-5" },
      navigation: { treatment: TREATMENT_ID, position: 45 },
    },
    params: {},
    search: { size: 20 },
  });
  expect(crumbs[1]!.href).toBe(
    `/experiments/${EXPERIMENT_ID}?treatment=${TREATMENT_ID}&page=3&size=20`,
  );
});
