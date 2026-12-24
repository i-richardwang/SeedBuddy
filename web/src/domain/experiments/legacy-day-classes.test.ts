import { expect, test } from "bun:test";

import { countClasses } from "../models/classes";
import type { DayEvidence } from "./cell-reading";
import {
  type CultureEvent,
  excludingEvent,
  observationOrdinals,
} from "./culture-events";
import type {
  CellReading,
  DesignObservation,
  Exclusion,
  ExperimentRecords,
  ObservationImageCell,
  Unit,
} from "./read-model";
import { experimentResult } from "./result";
import type { ManualReading } from "./schema";
import { statistic } from "./statistic";
import {
  counted,
  event,
  measuredDay,
  observation,
  photograph,
  records,
} from "./testing";

/*
 * How results were worked out while every observation counted classes of its own, copied from the last
 * version that did so and not to be tidied up. Results kept from before are worked out by today's code
 * with `legacyDayClasses`, and must come to exactly this.
 */
type OldDay = DesignObservation & { countedClasses: string[] };

function oldUnfound(image: DayEvidence["image"], classes: readonly string[]) {
  if (!image?.detectionTally || image.annotationTally) return [];
  return classes.filter((name) => !image.detectionClasses.includes(name));
}

function oldReading(
  { image, manual }: DayEvidence,
  classes: readonly string[],
): CellReading | null {
  if (manual && classes.every((name) => Object.hasOwn(manual.tally, name)))
    return { count: countClasses(manual.tally, classes), source: "manual" };
  if (!image) return null;
  const tally = image.annotationTally ?? image.detectionTally;
  if (!tally || oldUnfound(image, classes).length) return null;
  return {
    count: countClasses(tally, classes),
    source: image.annotationTally ? "review" : "detection",
  };
}

interface OldEvidence extends DayEvidence {
  observation: OldDay;
}

function oldUnit(
  unit: { events: readonly CultureEvent[]; baseline: string | null },
  days: readonly OldEvidence[],
  countsUnclear: boolean,
) {
  const ordinals = observationOrdinals(days.map((day) => day.observation));
  const analyse = (day: OldEvidence, classes: readonly string[]) => {
    const reading = oldReading(day, classes);
    const left = excludingEvent(unit.events, day.observation, ordinals);
    const unclear =
      !countsUnclear &&
      day.image?.unclear === true &&
      reading?.source !== "manual";
    const exclusion: Exclusion | null = left
      ? { reason: "event", event: left }
      : unclear
        ? { reason: "unclear" }
        : null;
    return {
      reading,
      unfoundClasses: reading ? [] : oldUnfound(day.image, classes),
      exclusion,
    };
  };
  const first = days.reduce((a, b) =>
    b.observation.ordinal < a.observation.ordinal ? b : a,
  ).observation;
  const named = days.find(
    (day) => day.observation.id === (unit.baseline ?? first.id),
  )!;
  const over = analyse(named, first.countedClasses);
  const count = over.exclusion ? null : (over.reading?.count ?? null);
  const gap =
    over.exclusion?.reason ??
    (!over.reading ? "unread" : over.reading.count === 0 ? "zero" : null);
  const analysed = days.map((day) => {
    const analysis = analyse(day, day.observation.countedClasses);
    const rated =
      analysis.reading !== null &&
      analysis.exclusion === null &&
      day.observation.ordinal > named.observation.ordinal;
    return { analysis, rated };
  });
  return {
    days: analysed.map(({ analysis, rated }) => ({
      ...analysis,
      rate: rated && count ? analysis.reading!.count / count : null,
    })),
    baseline: {
      observation: named.observation.id,
      count,
      source: over.exclusion ? null : (over.reading?.source ?? null),
      gap,
      named: unit.baseline !== null,
      wanted: !count && analysed.some(({ rated }) => rated),
    },
  };
}

/** A repeatable stream of numbers in [0, 1). */
function stream(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const CLASSES = ["ungerminated", "germinated", "empty", "dead"];

test("results by each day's own classes are the ones the days used to give", () => {
  const random = stream(27);
  const chance = (share: number) => random() < share;
  const below = (limit: number) => Math.floor(random() * limit);
  const some = (): string[] => {
    const chosen = CLASSES.filter(() => chance(0.5));
    return chosen.length ? chosen : [CLASSES[below(CLASSES.length)]!];
  };
  const tally = (classes: readonly string[]) =>
    Object.fromEntries(classes.map((name) => [name, below(12)]));
  const EVENTS = [
    "contaminated",
    "nonviable",
    "discarded",
    "harvested",
    "missing",
  ] as const;

  let rates = 0;
  for (let round = 0; round < 800; round++) {
    const days: OldDay[] = Array.from({ length: 1 + below(4) }, (_, index) => ({
      ...observation(index + 1),
      countedClasses: some(),
    }));
    const units: Unit[] = Array.from({ length: 1 + below(5) }, (_, index) => ({
      id: `unit-${index}`,
      code: `U-${index}`,
      treatment: chance(0.5) ? "t" : "c",
      events: chance(0.3)
        ? [event(EVENTS[below(5)]!, days[below(days.length)]!)]
        : [],
      baseline: chance(0.2) ? days[below(days.length)]!.id : null,
      initialCount: null,
    }));
    const images: ObservationImageCell[] = [];
    const manualReadings: ManualReading[] = [];
    for (const { id } of units)
      for (const day of days) {
        if (chance(0.8)) {
          const found = chance(0.8) ? CLASSES : some();
          images.push(
            photograph(id, day, {
              detectionClasses: found,
              detectionTally: chance(0.85) ? tally(found) : null,
              annotationTally: chance(0.3) ? tally(CLASSES) : null,
              unclear: chance(0.15),
            }),
          );
        }
        if (chance(0.2)) manualReadings.push(counted(id, day, tally(some())));
      }
    const base = records();
    const source: ExperimentRecords = {
      ...base,
      experiment: {
        ...base.experiment,
        countsUnclear: chance(0.5),
        measurement: measuredDay(
          days.at(-1)!.countedClasses,
          days[0]!.countedClasses,
        ),
      },
      treatments: ["t", "c"].map((id, index) => ({
        id,
        name: id,
        factor: null,
        note: "",
        position: index + 1,
      })),
      units,
      observations: days,
      images,
      manualReadings,
    };

    const now = experimentResult(
      source,
      new Map(days.map((day) => [day.id, day.countedClasses])),
    );
    const before = units.map((unit) =>
      oldUnit(
        unit,
        days.map((day) => {
          const here = (item: { unit: string; observation: string }) =>
            item.unit === unit.id && item.observation === day.id;
          return {
            observation: day,
            image: images.find(here) ?? null,
            manual: manualReadings.find(here) ?? null,
          };
        }),
        source.experiment.countsUnclear,
      ),
    );

    expect(
      now.rows.map(({ cells, baseline }) => ({
        days: cells.map(({ reading, unfoundClasses, exclusion, rate }) => ({
          reading,
          unfoundClasses,
          exclusion,
          rate,
        })),
        baseline,
      })) as unknown,
    ).toEqual(before);
    expect(now.summary.unrated as unknown).toEqual(
      units.flatMap(({ id, code }, index) => {
        const { wanted, gap } = before[index]!.baseline;
        return wanted && gap ? [{ id, code, gap }] : [];
      }),
    );
    expect(
      now.summary.cells.map(({ treatment, observation, count, rate }) => ({
        treatment,
        observation,
        count,
        rate,
      })),
    ).toEqual(
      ["t", "c"].flatMap((treatment) =>
        days.map((day, at) => {
          const valid = units.flatMap((unit, index) => {
            const cell = before[index]!.days[at]!;
            return unit.treatment === treatment &&
              cell.reading &&
              !cell.exclusion
              ? [cell]
              : [];
          });
          rates += valid.filter(({ rate }) => rate !== null).length;
          return {
            treatment,
            observation: day.id,
            count: statistic(valid.map(({ reading }) => reading!.count)),
            rate: statistic(
              valid.flatMap(({ rate }) => (rate === null ? [] : [rate])),
            ),
          };
        }),
      ),
    );
  }
  expect(rates).toBeGreaterThan(500);
});
