import { eq, sql } from "drizzle-orm";

import { type JoinedDish, joinedDishes, showDishes } from "../images/public";
import { among, type Executor } from "../infra/db/client";
import { lockUnitRows } from "../infra/db/locks";
import {
  experimentObservationImages,
  experimentUnits,
  imageDishes,
} from "../infra/db/schema";
import { atImageUnit } from "./records";

/** The dishes that pairs of one and the same dish make another, each with the smallest it is. */
function sameDishes(pairs: readonly (readonly [string, string])[]) {
  const joined = new Map<string, string>();
  const keptFor = (dish: string): string => {
    let kept = dish;
    for (let next = joined.get(kept); next; next = joined.get(kept))
      kept = next;
    return kept;
  };
  for (const pair of pairs) {
    const [kept, other] = pair.map(keptFor).sort() as [string, string];
    if (kept !== other) joined.set(other, kept);
  }
  return [...joined.keys()].map((dish): JoinedDish => ({
    dish,
    kept: keptFor(dish),
  }));
}

/**
 * Makes one dish of the units and photographs that these placements show to be one, in whichever
 * experiments they are. A photograph shows the dish it was first placed on, whether or not a unit
 * still holds it or it was uploaded again since, so its next unit is that dish too. This only ever
 * joins. The caller holds the photographs' locks, so nobody else is giving one of them to a unit.
 */
export async function joinDishes(
  digests: readonly string[],
  db: Executor,
): Promise<void> {
  await lockUnitRows(db);
  const placed = await db
    .select({
      digest: experimentObservationImages.imageId,
      shown: imageDishes.dishId,
      dish: experimentUnits.dishId,
    })
    .from(experimentObservationImages)
    .innerJoin(experimentUnits, atImageUnit())
    .leftJoin(
      imageDishes,
      eq(imageDishes.imageId, experimentObservationImages.imageId),
    )
    .where(among(experimentObservationImages.imageId, digests));
  const joined = sameDishes(
    placed.flatMap(({ shown, dish }) =>
      shown === null ? [] : [[shown, dish] as const],
    ),
  );
  if (joined.length)
    await db
      .update(experimentUnits)
      .set({ dishId: sql`joined.kept` })
      .from(joinedDishes(joined))
      .where(eq(experimentUnits.dishId, sql`joined.dish`));
  await showDishes(
    placed.filter(({ shown }) => shown === null),
    joined,
    db,
  );
}
