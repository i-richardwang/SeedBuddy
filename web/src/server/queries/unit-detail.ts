import {
  and,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";

import {
  CULTURE_EVENT_TYPES,
  cultureEventExcludesFromAnalysis,
  TERMINAL_CULTURE_EVENT_TYPES,
} from "../../domain/experiments/culture-events";
import { requiredManualClasses } from "../../domain/experiments/measurement";
import type {
  DayRecord,
  UnitDetailRead,
  UnitNavigation,
  UnitNavigationEntry,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  UnitRef,
} from "../../domain/experiments/schema";
import type { DishCircle } from "../../domain/images/coverage";
import { pendingImageStats } from "../annotations/public";
import {
  atUnitTreatment,
  listManualReadings,
  listUnits,
  manualReadingHistory,
  UNIT_ORDER,
  unitDeletionRefusal,
} from "../experiments/public";
import { imageDishState } from "../images/public";
import type { Executor } from "../infra/db/client";
import {
  annotationHeads,
  experimentCultureEvents,
  experimentObservationImages,
  experimentObservations,
  experimentTreatments,
  experimentUnits,
  manualReadingHeads,
  images as storedImages,
  users,
} from "../infra/db/schema";
import { experimentDesign } from "./experiment-design";
import { experimentObservationImageDetail } from "./experiment-observation-image-detail";
import { listImageCells } from "./experiment-records";

export interface UnitView {
  observation?: string;
  treatment?: string;
}

export async function unitDetail(
  ref: UnitRef,
  view: UnitView,
  db: Executor,
): Promise<UnitDetailRead | null> {
  const design = await experimentDesign(ref.experiment, db);
  if (!design) return null;
  const [unit] = await listUnits(ref.experiment, db, { units: [ref.unit] });
  if (!unit) return null;
  if (view.treatment !== undefined && view.treatment !== unit.treatment) {
    return { instead: { treatment: null } };
  }
  const own = { units: { units: [unit.id] } };
  const [images, manualReadings] = await Promise.all([
    listImageCells(design.experiment, db, own),
    listManualReadings(ref.experiment, db, own),
  ]);
  const frames = await readImageFrames(
    images.map((image) => image.digest),
    // An archive reads frozen evidence, and where the dish is can still be corrected.
    design.model.area === "dish" && design.experiment.archivedAt === null,
    db,
  );
  const imageByDay = new Map(images.map((image) => [image.observation, image]));
  const manualByDay = new Map(
    manualReadings.map((reading) => [reading.observation, reading]),
  );
  const series = design.observations.map((observation) => {
    const image = imageByDay.get(observation.id);
    return {
      observation,
      image: image ? { ...image, ...frames.get(image.digest)! } : null,
      manual: manualByDay.get(observation.id) ?? null,
    };
  });
  const latest = [...series].reverse();
  const viewing =
    view.observation === undefined
      ? (latest.find((item) => item.image) ??
        latest.find((item) => item.manual) ??
        latest[0])
      : series.find((item) => item.observation.id === view.observation);
  if (view.observation !== undefined && !viewing) return null;
  const treatment = view.treatment ?? null;
  const [navigation, deletionRefusal, records, history, shown] =
    await Promise.all([
      readNavigation(
        ref,
        design.experiment,
        treatment,
        viewing?.observation ?? null,
        db,
      ),
      unitDeletionRefusal(ref.experiment, unit, db),
      viewing ? readDayRecords(ref, viewing.observation.id, db) : [],
      viewing
        ? manualReadingHistory(
            ref.experiment,
            { ...own, observation: viewing.observation.id },
            db,
          )
        : null,
      viewing?.image
        ? experimentObservationImageDetail(
            { experiment: ref.experiment, observationImage: viewing.image.id },
            db,
          )
        : null,
    ]);
  return {
    experiment: design.experiment,
    unit,
    treatments: design.treatments,
    navigation,
    removable: deletionRefusal === null,
    observations: series,
    observation: viewing?.observation.id ?? null,
    records,
    manualHistory: history?.get(unit.id) ?? [],
    shown,
  };
}

/** Records from before they named their author, or by an account since deleted, are left out. */
async function readDayRecords(
  { experiment, unit }: UnitRef,
  observation: string,
  db: Executor,
): Promise<DayRecord[]> {
  const onDay = (
    table: typeof manualReadingHeads | typeof experimentCultureEvents,
  ) =>
    and(
      eq(table.experimentId, experiment),
      eq(table.unitId, unit),
      eq(table.observationId, observation),
    );
  const [counts, events] = await Promise.all([
    db
      .select({ recordedBy: users.name })
      .from(manualReadingHeads)
      .innerJoin(users, eq(users.id, manualReadingHeads.recordedBy))
      .where(onDay(manualReadingHeads)),
    db
      .select({ record: experimentCultureEvents.type, recordedBy: users.name })
      .from(experimentCultureEvents)
      .innerJoin(users, eq(users.id, experimentCultureEvents.recordedBy))
      .where(onDay(experimentCultureEvents))
      .orderBy(experimentCultureEvents.recordedAt, experimentCultureEvents.id),
  ]);
  return [
    ...counts.map((row) => ({ record: "count" as const, ...row })),
    ...events,
  ];
}

export async function readNavigation(
  { experiment: experimentId, unit: unitId }: UnitRef,
  experiment: Experiment,
  treatment: string | null,
  observation: ExperimentObservation | null,
  db: Executor,
): Promise<UnitNavigation> {
  const ranked = rankUnits(experimentId, treatment, db);
  const [stand] = await db
    .select({
      position: ranked.position,
      total: ranked.total,
      previous: ranked.previous,
      next: ranked.next,
    })
    .from(ranked)
    .where(eq(ranked.id, unitId));
  const { position, total, previous, next } = stand!;
  const review =
    observation && experiment.archivedAt === null
      ? await readReviewQueue(ranked, experiment, position, observation, db)
      : { toReview: 0, nextToReview: null };
  return { treatment, position, total, previous, next, ...review };
}

// Column aliases avoid colliding with base table columns so correlated subqueries can reference them.
function rankUnits(
  experimentId: string,
  treatment: string | null,
  db: Executor,
) {
  const order = sql`over (order by ${sql.join(UNIT_ORDER, sql`, `)})`;
  const entry = sql`json_build_object('id', ${experimentUnits.id}, 'code', ${experimentUnits.code}, 'treatment', ${experimentUnits.treatmentId})`;
  return db
    .select({
      id: sql<string>`${experimentUnits.id}`.as("ranked_id"),
      code: sql<string>`${experimentUnits.code}`.as("ranked_code"),
      treatment: sql<string>`${experimentUnits.treatmentId}`.as(
        "ranked_treatment",
      ),
      position: sql<number>`row_number() ${order}`
        .mapWith(Number)
        .as("ranked_position"),
      total: sql<number>`count(*) over ()`.mapWith(Number).as("ranked_total"),
      previous: sql<UnitNavigationEntry | null>`lag(${entry}) ${order}`.as(
        "ranked_previous",
      ),
      next: sql<UnitNavigationEntry | null>`lead(${entry}) ${order}`.as(
        "ranked_next",
      ),
    })
    .from(experimentUnits)
    .innerJoin(experimentTreatments, atUnitTreatment())
    .where(
      and(
        eq(experimentUnits.experimentId, experimentId),
        treatment === null
          ? undefined
          : eq(experimentUnits.treatmentId, treatment),
      ),
    )
    .as("ranked");
}

async function readReviewQueue(
  ranked: ReturnType<typeof rankUnits>,
  experiment: Experiment,
  position: number,
  observation: ExperimentObservation,
  db: Executor,
): Promise<Pick<UnitNavigation, "toReview" | "nextToReview">> {
  const { id: experimentId, modelId, countsUnclear, measurement } = experiment;
  const events = experimentCultureEvents;
  const manual = manualReadingHeads;
  const photo = experimentObservationImages;
  const requiredClasses = sql.join(
    requiredManualClasses(measurement, observation).map((name) => sql`${name}`),
    sql`, `,
  );
  const excluded = db
    .select({ id: events.id })
    .from(events)
    .innerJoin(
      experimentObservations,
      and(
        eq(experimentObservations.experimentId, events.experimentId),
        eq(experimentObservations.id, events.observationId),
      ),
    )
    .where(
      and(
        eq(events.experimentId, experimentId),
        eq(events.unitId, ranked.id),
        or(
          and(
            inArray(
              events.type,
              CULTURE_EVENT_TYPES.filter(cultureEventExcludesFromAnalysis),
            ),
            lte(experimentObservations.observedOn, observation.observedOn),
          ),
          and(
            inArray(events.type, [...TERMINAL_CULTURE_EVENT_TYPES]),
            lt(experimentObservations.observedOn, observation.observedOn),
          ),
        ),
      ),
    );
  const [next] = await db
    .select({
      id: ranked.id,
      code: ranked.code,
      treatment: ranked.treatment,
      queue: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(ranked)
    .innerJoin(
      photo,
      and(
        eq(photo.experimentId, experimentId),
        eq(photo.unitId, ranked.id),
        eq(photo.observationId, observation.id),
      ),
    )
    .innerJoin(storedImages, eq(storedImages.id, photo.imageId))
    .leftJoin(
      annotationHeads,
      and(
        eq(annotationHeads.imageId, photo.imageId),
        eq(annotationHeads.modelId, modelId),
      ),
    )
    .leftJoin(
      manual,
      and(
        eq(manual.experimentId, photo.experimentId),
        eq(manual.observationId, photo.observationId),
        eq(manual.unitId, photo.unitId),
      ),
    )
    .where(
      and(
        ne(ranked.position, position),
        notExists(excluded),
        countsUnclear ? undefined : eq(storedImages.unclear, false),
        or(
          isNull(manual.unitId),
          sql`not (${manual.tally} ?& array[${requiredClasses}]::text[])`,
        ),
        or(
          pendingImageStats(photo.imageId, modelId).hasPendingAi,
          isNull(annotationHeads.imageId),
          eq(annotationHeads.complete, false),
        ),
      ),
    )
    .orderBy(sql`${ranked.position} < ${position}`, ranked.position)
    .limit(1);
  return next
    ? {
        toReview: next.queue,
        nextToReview: {
          id: next.id,
          code: next.code,
          treatment: next.treatment,
        },
      }
    : { toReview: 0, nextToReview: null };
}

async function readImageFrames(
  digests: readonly string[],
  withDish: boolean,
  db: Executor,
): Promise<
  Map<string, { width: number; height: number; dish: DishCircle | null }>
> {
  if (digests.length === 0) return new Map();
  const rows = await db
    .select({
      digest: storedImages.id,
      width: storedImages.width,
      height: storedImages.height,
      dishAnalysis: storedImages.dishAnalysis,
      dishOverride: storedImages.dishOverride,
    })
    .from(storedImages)
    .where(inArray(storedImages.id, [...digests]));
  return new Map(
    rows.map(({ digest, ...image }) => [
      digest,
      {
        width: image.width,
        height: image.height,
        dish: withDish ? imageDishState(image).circle : null,
      },
    ]),
  );
}
