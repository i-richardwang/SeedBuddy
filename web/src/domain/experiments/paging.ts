import type {
  SheetRow,
  UnitNavigation,
  UnitPage,
  UnitPageRequest,
} from "./read-model";
import type { Treatment } from "./schema";

/** One page of a result kept whole, found as the database finds one. Null for an unknown treatment. */
export function unitPageOf(
  rows: readonly SheetRow[],
  treatments: readonly Treatment[],
  { treatment, query, page, pageSize }: UnitPageRequest,
): UnitPage | null {
  if (treatment !== null && !treatments.some(({ id }) => id === treatment))
    return null;
  const asked = query?.trim() || undefined;
  const wanted = asked?.toLowerCase();
  const holds = (text: string) =>
    wanted === undefined || text.toLowerCase().includes(wanted);
  const named = new Set(
    treatments.filter(({ name }) => holds(name)).map(({ id }) => id),
  );
  const chosen = rows.filter(
    ({ unit }) =>
      (treatment === null || unit.treatment === treatment) &&
      (holds(unit.code) || named.has(unit.treatment)),
  );
  return {
    rows: chosen.slice((page - 1) * pageSize, page * pageSize),
    treatment,
    ...(asked ? { query: asked } : {}),
    total: chosen.length,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(chosen.length / pageSize)),
  };
}

export function unitPageShown(
  asked: UnitPageRequest,
  read: UnitPage | null,
): { page: UnitPage } | { instead: UnitPageRequest } {
  if (read === null) {
    return { instead: { ...asked, treatment: null, page: 1 } };
  }
  return asked.page > read.pages
    ? { instead: { ...asked, page: read.pages } }
    : { page: read };
}

export function unitPageHolding(
  { treatment, position }: Pick<UnitNavigation, "treatment" | "position">,
  pageSize: number,
): UnitPageRequest {
  return { treatment, page: Math.ceil(position / pageSize), pageSize };
}
