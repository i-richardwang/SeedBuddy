import { afterAll, expect } from "bun:test";
import { sql } from "drizzle-orm";

import { database } from "../src/server/infra/db/client";
import { experimentUnits, imageDishes } from "../src/server/infra/db/schema";
import { placedDishes } from "../src/server/testing/experiments";

// Preloaded once for the suite so even the last fixture must leave valid placements.
afterAll(async () => {
  const mismatches = await placedDishes(await database())
    .where(
      sql`${imageDishes.dishId} is distinct from ${experimentUnits.dishId}`,
    )
    .limit(5);
  expect(mismatches).toEqual([]);
});
