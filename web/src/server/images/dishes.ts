import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

/**
 * Pairs each photograph in an experiment (`own`) with every photograph of the same culture dish
 * (`mate`), itself included. Dishes reach across experiments and models: they are what was photographed.
 */
export const dishMates = sql`experiment_observation_images own
  join experiment_units own_unit on own_unit.experiment_id=own.experiment_id and own_unit.id=own.unit_id
  join experiment_units mate_unit on mate_unit.dish_id=own_unit.dish_id
  join experiment_observation_images mate on mate.experiment_id=mate_unit.experiment_id and mate.unit_id=mate_unit.id`;

/** The photographs whose ids `photos` selects as `image_id`, and every other one of their dishes. */
export function wholeDishes(photos: SQL): SQL {
  return sql`(with named as (${photos})
    select image_id from named
    union select mate.image_id from named, ${dishMates} where own.image_id=named.image_id)`;
}

/**
 * Names the dish a photograph shows. Units that hold one photograph are one dish, so any of them
 * answers; a photograph no unit holds stands for a dish of its own.
 */
export function dishOf(imageId: SQLWrapper) {
  // Nested, or a query of one table drops the column's table and the inner tables' own is read.
  const image = sql`${imageId}`;
  return sql<string>`coalesce((select dish_unit.dish_id::text
    from experiment_observation_images dish_photo
    join experiment_units dish_unit on dish_unit.experiment_id=dish_photo.experiment_id and dish_unit.id=dish_photo.unit_id
    where dish_photo.image_id=${image} limit 1), ${image})`;
}
