import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import {
  type AnalysisFrame,
  analysisFrame,
  unitAnalysis,
} from "../../domain/experiments/analysis";
import {
  cellReading,
  type EvidenceDay,
} from "../../domain/experiments/cell-reading";
import {
  CULTURE_EVENT_TYPES,
  type CultureEvent,
  type CultureEventType,
} from "../../domain/experiments/culture-events";
import { dayCountings } from "../../domain/experiments/measurement";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { measuredDay, sameDay } from "../../domain/experiments/testing";
import type { Tally } from "../../domain/models/classes";
import { createObservation } from "../experiments/observations";
import { updateExperiment } from "../experiments/public";
import { listObservations, listUnits } from "../experiments/records";
import { database, snapshot } from "../infra/db/client";
import {
  annotationChangesets,
  annotationRevisions,
  annotations,
  changesetImages,
  changesetOps,
  experimentCultureEvents,
  experimentManualReadingRevisions,
  experimentManualReadings,
  experimentObservationImages,
  experimentUnits,
  images,
} from "../infra/db/schema";
import { contentDigest } from "../infra/digest";
import { createModel } from "../models/registry";
import { createExperiment } from "../testing/experiments";
import { readNavigation } from "./unit-detail";

const RECORDED = "2026-08-20T00:00:00.000Z";
const EDGE = 64;
const CLASSES = ["germinated", "ungerminated"] as const;
const DAYS = ["before", "asked", "after"] as const;
type Day = (typeof DAYS)[number];

const EVENTS: [CultureEventType, Day][][] = [
  [],
  ...CULTURE_EVENT_TYPES.flatMap((type) =>
    DAYS.map((day): [CultureEventType, Day][] => [[type, day]]),
  ),
  [
    ["harvested", "before"],
    ["contaminated", "after"],
  ],
  [
    ["harvested", "asked"],
    ["nonviable", "asked"],
  ],
];
const MANUAL = ["none", "partial", "complete"] as const;
const ANNOTATION = ["none", "draft", "confirmed"] as const;
/** `closed` holds a rejected change and one nobody submitted, which leave nothing to decide. */
const PROPOSAL = ["none", "closed", "change", "scan"] as const;

interface Unit {
  id: string;
  code: string;
  treatment: string;
  digest: string;
  events: CultureEvent[];
  manual: Tally | null;
  annotation: (typeof ANNOTATION)[number];
  proposal: (typeof PROPOSAL)[number];
  unclear: boolean;
}

/** One unit for every combination, each with a photograph on the asked day. */
function everyUnit(
  days: Record<Day, ExperimentObservation>,
  treatments: string[],
): Unit[] {
  const tallies: Record<(typeof MANUAL)[number], Tally | null> = {
    none: null,
    partial: { [CLASSES[0]]: 1 },
    complete: Object.fromEntries(CLASSES.map((name) => [name, 1])),
  };
  const units = EVENTS.flatMap((events) =>
    MANUAL.flatMap((manual) =>
      ANNOTATION.flatMap((annotation) =>
        PROPOSAL.flatMap((proposal) =>
          [false, true].map((unclear) => ({
            events: events.map(([type, day]) => ({
              id: randomUUID(),
              type,
              observation: days[day].id,
              recordedAt: RECORDED,
            })),
            manual: tallies[manual],
            annotation,
            proposal,
            unclear,
          })),
        ),
      ),
    ),
  );
  return units.map((unit, index) => ({
    ...unit,
    id: randomUUID(),
    // Thirds cut across every dimension; numbers past 9 also tell natural order from text order.
    treatment: treatments[index % 3 === 0 ? 1 : 0]!,
    code: `unit-${index}`,
    digest: contentDigest(`review-queue-${index}`),
  }));
}

async function store(
  experiment: { id: string; modelId: string },
  days: Record<Day, ExperimentObservation>,
  units: Unit[],
) {
  const db = await database();
  const at = new Date(RECORDED);
  const { modelId } = experiment;
  const own = { experimentId: experiment.id };
  const added = {
    id: "box",
    class: CLASSES[0],
    bbox: { x: 1, y: 1, width: 4, height: 4 },
  };
  const change = {
    op: { type: "add" as const, box: added },
    delta: { before: [], after: [added] },
  };
  await db.insert(experimentUnits).values(
    units.map(({ id, code, treatment }) => ({
      ...own,
      id,
      dishId: id,
      code,
      treatmentId: treatment,
    })),
  );
  await db.insert(images).values(
    units.map(({ digest, unclear }) => ({
      id: digest,
      width: EDGE,
      height: EDGE,
      bytes: 1,
      unclear,
      receivedAt: at,
    })),
  );
  await db.insert(experimentObservationImages).values(
    units.map(({ id, digest, code }) => ({
      ...own,
      id: randomUUID(),
      unitId: id,
      observationId: days.asked.id,
      imageId: digest,
      filename: `${code}.jpg`,
    })),
  );
  await db.insert(experimentCultureEvents).values(
    units.flatMap(({ id: unitId, events }) =>
      events.map(({ id, type, observation }) => ({
        ...own,
        id,
        unitId,
        observationId: observation,
        type,
        recordedAt: at,
      })),
    ),
  );
  const counts = units.flatMap(({ id, manual }) =>
    manual
      ? [
          {
            ...own,
            id: randomUUID(),
            unitId: id,
            observationId: days.asked.id,
            tally: manual,
            recordedAt: at,
          },
        ]
      : [],
  );
  await db.insert(experimentManualReadingRevisions).values(counts);
  await db.insert(experimentManualReadings).values(
    counts.map(({ id, unitId, observationId }) => ({
      ...own,
      unitId,
      observationId,
      revisionId: id,
    })),
  );
  const revisions = units.flatMap(({ digest, annotation }) =>
    annotation === "none"
      ? []
      : [{ id: randomUUID(), digest, complete: annotation === "confirmed" }],
  );
  await db.insert(annotationRevisions).values(
    revisions.map(({ id, digest, complete }) => ({
      id,
      imageId: digest,
      modelId,
      actor: "reviewer",
      source: "human" as const,
      beforeComplete: false,
      complete,
      ops: [],
      delta: { before: [], after: [] },
      document: {
        schemaVersion: 1 as const,
        image: { digest, width: EDGE, height: EDGE },
        instances: [],
      },
      createdAt: at,
    })),
  );
  await db.insert(annotations).values(
    revisions.map(({ id, digest }) => ({
      imageId: digest,
      modelId,
      revisionId: id,
    })),
  );
  const [submitted, open] = [randomUUID(), randomUUID()];
  await db.insert(annotationChangesets).values(
    [submitted, open].map((id) => ({
      id,
      modelId,
      title: id,
      actor: "agent",
      frozen: id === submitted,
      createdAt: at,
    })),
  );
  const having = (...proposals: Unit["proposal"][]) =>
    units.filter((unit) => proposals.includes(unit.proposal));
  await db.insert(changesetImages).values([
    ...having("change", "closed").map(({ digest }) => ({
      changesetId: submitted,
      imageId: digest,
      kind: "patch" as const,
    })),
    ...having("scan").map(({ digest }) => ({
      changesetId: submitted,
      imageId: digest,
      kind: "scan" as const,
      scanStatus: "pending" as const,
    })),
    ...having("closed").map(({ digest }) => ({
      changesetId: open,
      imageId: digest,
      kind: "patch" as const,
    })),
  ]);
  await db.insert(changesetOps).values([
    ...having("change").map(({ digest }) => ({
      ...change,
      id: randomUUID(),
      changesetId: submitted,
      imageId: digest,
    })),
    ...having("closed").flatMap(({ digest }) => [
      {
        ...change,
        id: randomUUID(),
        changesetId: submitted,
        imageId: digest,
        status: "rejected" as const,
        decidedBy: "reviewer",
      },
      {
        ...change,
        id: randomUUID(),
        changesetId: open,
        imageId: digest,
      },
    ]),
  ]);
  // Bulk rows arrive without statistics, and the planner would scan where production seeks.
  await db.execute(sql`analyze`);
}

/** What the domain says of one unit, from the evidence the test wrote rather than what a query read back. */
function needsReview(
  unit: Unit,
  days: Record<Day, ExperimentObservation>,
  frame: AnalysisFrame,
): boolean {
  const evidence = DAYS.map((day): EvidenceDay => ({
    observation: days[day],
    image:
      day === "asked"
        ? {
            annotationTally: unit.annotation === "confirmed" ? {} : null,
            detectionTally: null,
            detectionClasses: [],
            unclear: unit.unclear,
          }
        : null,
    manual: day === "asked" && unit.manual ? { tally: unit.manual } : null,
  }));
  const asked = DAYS.indexOf("asked");
  const { exclusion } = unitAnalysis(
    { events: unit.events, baseline: null, initialCount: null },
    evidence,
    frame,
  ).days[asked]!;
  // A photograph still matters while any count of the day would come from it.
  const byHand = dayCountings(frame.experiment.measurement, days.asked).every(
    (counting) => cellReading(evidence[asked], counting)?.source === "manual",
  );
  const pending =
    unit.annotation !== "confirmed" ||
    unit.proposal === "change" ||
    unit.proposal === "scan";
  return exclusion === null && !byHand && pending;
}

test("the review queue agrees with the domain on every unit, in unit order", async () => {
  // A model with no version asks for no inference, which other tests would have to work through.
  const model = await createModel({
    id: "review-queue-matrix",
    name: "Review queue matrix",
    classes: [...CLASSES],
  });
  const experiment = await createExperiment({
    model: model.id,
    name: "Review queue matrix",
    inoculatedOn: "2026-08-01",
    treatments: [
      { name: "Q", replicates: 1 },
      { name: "P", replicates: 1 },
    ],
  });
  // Recorded out of order: only the dates may decide what comes before what.
  const recorded: Record<Day, string> = {
    after: "2026-08-15",
    before: "2026-08-08",
    asked: "2026-08-11",
  };
  for (const observedOn of Object.values(recorded))
    await createObservation({
      experiment: experiment.id,
      observedOn,
      note: "",
    });
  const db = await database();
  const observations = await listObservations(experiment.id, db);
  const day = (name: Day) =>
    observations.find((item) => item.observedOn === recorded[name])!;
  const days = {
    before: day("before"),
    asked: day("asked"),
    after: day("after"),
  };
  const blanks = await listUnits(experiment.id, db);
  const units = everyUnit(
    days,
    blanks.map((unit) => unit.treatment),
  );
  await store(experiment, days, units);

  const visible = [...CLASSES];
  for (const [countsUnclear, measurement] of [
    [false, measuredDay(visible, visible)],
    [true, measuredDay(visible, visible)],
    [false, measuredDay(["germinated"], visible)],
    [false, sameDay(["germinated"], visible)],
  ] as const) {
    const current = await updateExperiment({
      experiment: experiment.id,
      name: experiment.name,
      inoculatedOn: experiment.inoculatedOn,
      notes: "",
      baseMedium: "",
      explantType: "",
      plantMaterial: "",
      countsUnclear,
      measurement,
    });
    const frame = analysisFrame({ countsUnclear, measurement }, observations);
    for (const treatment of [null, blanks[1]!.treatment]) {
      // A treatment's blank unit comes first and has no photograph, so it never joins the queue.
      const shown = blanks
        .filter((blank) => treatment === null || blank.treatment === treatment)
        .flatMap((blank) => [
          { id: blank.id, code: blank.code, needed: false },
          ...units
            .filter((unit) => unit.treatment === blank.treatment)
            .map((unit) => ({
              id: unit.id,
              code: unit.code,
              needed: needsReview(unit, days, frame),
            })),
        ]);
      const queue = shown.filter((unit) => unit.needed);
      expect(queue.length).toBeGreaterThan(0);
      expect(queue.length).toBeLessThan(shown.length);
      // Each answer names the next member, so walking from the first unit all the way round
      // settles every unit: those passed over are out of the queue and those named are in it.
      const stops = [shown[0]!, ...queue];
      const answers = await snapshot(async (db) => {
        const read = [];
        for (const stop of stops) {
          const { toReview, nextToReview } = await readNavigation(
            { experiment: experiment.id, unit: stop.id },
            current,
            treatment,
            days.asked,
            db,
          );
          read.push({ at: stop.code, toReview, next: nextToReview?.code });
        }
        return read;
      });
      expect(answers).toEqual(
        stops.map((stop, index) => ({
          at: stop.code,
          toReview: queue.length - (stop.needed ? 1 : 0),
          next: (queue[index] ?? queue[0]!).code,
        })),
      );
    }
  }
}, 30_000);
