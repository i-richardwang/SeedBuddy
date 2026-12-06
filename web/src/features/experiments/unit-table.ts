import { z } from "zod";

import type { UnitPageRequest } from "../../domain/experiments/read-model";
import {
  DEFAULT_UNIT_PAGE_SIZE,
  UNIT_PAGE_SIZES,
} from "../../domain/experiments/schema";

export const unitTablePageSchema = z.number().int().min(1).default(1).catch(1);

export const unitTableSizeSchema = z
  .number()
  .refine((size) => UNIT_PAGE_SIZES.some((offered) => offered === size))
  .default(DEFAULT_UNIT_PAGE_SIZE)
  .catch(DEFAULT_UNIT_PAGE_SIZE);

export function unitTableSearch(units: UnitPageRequest) {
  return {
    treatment: units.treatment ?? undefined,
    q: units.query || undefined,
    page: units.page,
    size: units.pageSize,
  };
}
