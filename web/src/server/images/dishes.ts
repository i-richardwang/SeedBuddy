import { and, eq, isNull, type SQL, type SQLWrapper, sql } from "drizzle-orm";

import type { Executor } from "../infra/db/client";
import { images } from "../infra/db/schema";

/** The photographs whose ids `photos` selects as `image_id`, and every other one of their dishes. */
export function wholeDishes(photos: SQL): SQL {
  return sql`(with named as (${photos})
    select image_id from named
    union select mate.id from named
      join images own on own.id=named.image_id
      join images mate on mate.dish_id=own.dish_id)`;
}

/** Names the dish a photograph shows. One that was never on a unit stands for a dish of its own. */
export function dishOf(imageId: SQLWrapper) {
  // Nested, or a query of one table drops the column's table and the inner table's own is read.
  const image = sql`${imageId}`;
  return sql<string>`coalesce((select shown.dish_id::text from images shown where shown.id=${image}), ${image})`;
}

/** A dish that turned out to be another one, and which it is. */
export interface JoinedDish {
  dish: string;
  kept: string;
}

/** The joined dishes as `joined(dish, kept)`, for an update to read from. */
export function joinedDishes(joined: readonly JoinedDish[]): SQL {
  const column = (values: string[]) => sql`${sql.param(values)}::uuid[]`;
  return sql`unnest(${column(joined.map(({ dish }) => dish))}, ${column(joined.map(({ kept }) => kept))}) as joined(dish, kept)`;
}

/**
 * Says which dish photographs show, once a unit holds them for the first time, and follows the units
 * whose dishes are joined. Nothing takes a dish from a photograph again: it was taken of that dish.
 * The caller holds the units' lock.
 */
export async function showDishes(
  photos: readonly { digest: string; dish: string }[],
  joined: readonly JoinedDish[],
  db: Executor,
): Promise<void> {
  if (photos.length)
    await db
      .update(images)
      .set({ dishId: sql`shown.dish` })
      .from(
        sql`unnest(${sql.param(photos.map(({ digest }) => digest))}::text[], ${sql.param(photos.map(({ dish }) => dish))}::uuid[]) as shown(digest, dish)`,
      )
      .where(and(eq(images.id, sql`shown.digest`), isNull(images.dishId)));
  if (joined.length)
    await db
      .update(images)
      .set({ dishId: sql`joined.kept` })
      .from(joinedDishes(joined))
      .where(eq(images.dishId, sql`joined.dish`));
}
