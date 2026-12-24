import { eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";

import type { Executor } from "../infra/db/client";
import { imageDishes } from "../infra/db/schema";

/** The photographs whose ids `photos` selects as `image_id`, and every other one of their dishes. */
export function wholeDishes(photos: SQL): SQL {
  return sql`(with named as (${photos})
    select image_id from named
    union select mate.image_id from named
      join image_dishes own on own.image_id=named.image_id
      join image_dishes mate on mate.dish_id=own.dish_id)`;
}

/** Names the dish a photograph shows. One that was never on a unit stands for a dish of its own. */
export function dishOf(imageId: SQLWrapper) {
  // Nested, or a query of one table drops the column's table and the inner table's own is read.
  const image = sql`${imageId}`;
  return sql<string>`coalesce((select shown.dish_id::text from image_dishes shown where shown.image_id=${image}), ${image})`;
}

/** A dish that turned out to be another one, and which it is. */
export interface JoinedDish {
  dish: string;
  kept: string;
}

const uuids = (values: string[]) => sql`${sql.param(values)}::uuid[]`;

/** The joined dishes as `joined(dish, kept)`, for an update to read from. */
export function joinedDishes(joined: readonly JoinedDish[]): SQL {
  return sql`unnest(${uuids(joined.map(({ dish }) => dish))}, ${uuids(joined.map(({ kept }) => kept))}) as joined(dish, kept)`;
}

/**
 * Says which dish photographs show, once a unit holds them for the first time, and follows the units
 * whose dishes are joined, for every photograph of those dishes whether or not its bytes are still
 * stored. Nothing takes a dish from a photograph again: it was taken of that dish. The caller holds
 * the units' lock.
 */
export async function showDishes(
  photos: readonly { digest: string; dish: string }[],
  joined: readonly JoinedDish[],
  db: Executor,
): Promise<void> {
  if (photos.length)
    await db
      .insert(imageDishes)
      .select(
        sql`select * from unnest(${sql.param(photos.map(({ digest }) => digest))}::text[], ${uuids(photos.map(({ dish }) => dish))})`,
      )
      .onConflictDoNothing();
  if (joined.length)
    await db
      .update(imageDishes)
      .set({ dishId: sql`joined.kept` })
      .from(joinedDishes(joined))
      .where(eq(imageDishes.dishId, sql`joined.dish`));
}
