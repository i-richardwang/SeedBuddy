import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { expectIsolatedRun } from "../../../test/isolated";
import {
  counted,
  event,
  observation,
  photograph,
} from "../../domain/experiments/testing";
import {
  incompleteDesign,
  initialDesign,
  submittedDesign,
} from "./DesignField";
import { FactorField, factorDraft, incompleteFactor } from "./FactorField";
import { unusedObservationDate } from "./RecordObservationDialog";
import { UnitDayCount } from "./UnitDayCount";

test("missing classes and unanswered manual overrides have a visible warning, even with a photo", () => {
  const day = observation(1);
  const image = photograph("unit", day, {
    detectionTally: { ungerminated: 0 },
    detectionClasses: ["ungerminated"],
  });
  const cell = {
    image,
    manual: null,
    reading: null,
    unfoundClasses: ["germinated"],
    exclusion: null,
    countDrop: null,
  };
  const shown = renderToStaticMarkup(
    <UnitDayCount modelId="seed-detector" observations={[day]} cell={cell} />,
  );
  expect(shown).toContain("Germinated");
  expect(shown).toContain("triangle-alert");
  const fallback = renderToStaticMarkup(
    <UnitDayCount
      modelId="seed-detector"
      observations={[day]}
      cell={{
        ...cell,
        unfoundClasses: [],
        manual: counted("unit", day, { germinated: 2 }),
        reading: { source: "review", count: 3 },
      }}
    />,
  );
  expect(fallback).toContain("triangle-alert");
  expect(fallback).toContain(">3<");
  const removed = renderToStaticMarkup(
    <UnitDayCount
      modelId="seed-detector"
      observations={[day]}
      cell={{
        ...cell,
        image: null,
        unfoundClasses: [],
        exclusion: { reason: "event", event: event("discarded", day) },
      }}
    />,
  );
  expect(removed).toContain("Discarded");
});
test("a count shows the one doubt most worth checking, and small doubts only in its details", () => {
  const [earlier, day] = [observation(1), observation(2)];
  const shown = (
    uncertainty: Parameters<typeof photograph>[2],
    overrides: Partial<Parameters<typeof UnitDayCount>[0]["cell"]> = {},
  ) =>
    renderToStaticMarkup(
      <UnitDayCount
        modelId="seed-detector"
        observations={[earlier, day]}
        cell={{
          image: photograph("unit", day, uncertainty),
          manual: null,
          reading: { source: "detection", count: 18 },
          unfoundClasses: [],
          exclusion: null,
          countDrop: null,
          ...overrides,
        }}
      />,
    );
  const doubtful = {
    uncertainty: { boxes: 18, lowConfidenceCount: 6, minScore: 0.31 },
  };
  expect(shown({})).not.toContain("<svg");
  expect(shown(doubtful)).toContain("scan-search");
  expect(shown(doubtful)).toContain("6 of 18 boxes scored below 50%");
  expect(
    shown({
      uncertainty: { boxes: 18, lowConfidenceCount: 1, minScore: 0.45 },
    }),
  ).not.toContain("<svg");
  expect(
    shown(doubtful, { reading: { source: "review", count: 18 } }),
  ).not.toContain("<svg");
  const fallen = shown(doubtful, {
    countDrop: { previousCount: 22, previousObservation: earlier.id },
  });
  expect(fallen).toContain("trending-down");
  expect(fallen).toContain("Below the 22 counted on Sep 1, 2026");
  expect(fallen).not.toContain("scan-search");
});
test("recording uses a free calendar date from today or inoculation, across month boundaries", () => {
  const days = [
    { ...observation(1), observedOn: "2028-02-28" },
    { ...observation(2), observedOn: "2028-02-29" },
  ];
  expect(unusedObservationDate("2028-02-28", days, "2028-01-01")).toBe(
    "2028-03-01",
  );
  expect(unusedObservationDate("2028-02-28", days, "2028-05-20")).toBe(
    "2028-05-20",
  );
});
test("recording at the end of the supported calendar finds an earlier free day or reports exhaustion", () => {
  const days = [{ ...observation(1), observedOn: "9999-12-31" }];
  expect(unusedObservationDate("9999-12-30", days, "9999-12-31")).toBe(
    "9999-12-30",
  );
  expect(unusedObservationDate("9999-12-31", days, "9999-12-31")).toBeNull();
});
test("incomplete factors block design submission and identify the missing pair", () => {
  const empty = factorDraft(null);
  expect(incompleteFactor(empty)).toBe(false);
  for (const factor of [
    { ...empty, name: "BA" },
    { ...empty, level: "1" },
    { ...empty, unit: "mg/L" },
  ]) {
    expect(
      incompleteDesign([{ ...initialDesign()[0]!, name: "T1", factor }]),
    ).toBe(true);
    expect(
      renderToStaticMarkup(
        <FactorField factor={factor} disabled={false} onChange={() => {}} />,
      ),
    ).not.toContain("Enter both");
    expect(
      renderToStaticMarkup(
        <FactorField
          factor={factor}
          disabled={false}
          showValidation
          onChange={() => {}}
        />,
      ),
    ).toContain("Enter both");
  }
  const factor = { name: "BA", level: "1", unit: "mg/L" };
  const rows = [{ ...initialDesign()[0]!, name: "T1", factor }];
  expect(incompleteDesign(rows)).toBe(false);
  expect(submittedDesign(rows)[0]?.factor).toEqual(factor);
});

test("workbench overrides, archived controls, reopen choices and summary measures", async () => {
  await expectIsolatedRun(
    "test/experiment-workflows.tsx",
    [],
    "Experiment workflow controls passed",
  );
}, 15_000);

test("unit table navigation with real router preserves link clicks, in-flight edits, and history", async () => {
  await expectIsolatedRun(
    "test/units-table-router.tsx",
    [],
    "Units table real router passed",
  );
}, 15_000);
