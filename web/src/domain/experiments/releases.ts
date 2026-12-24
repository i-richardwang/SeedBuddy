import { z } from "zod";

import { timestampSchema } from "../time";
import {
  experimentSummarySchema,
  resultSheetSchema,
  unitPageRequestSchema,
} from "./read-model";
import { experimentIdSchema, experimentRefSchema } from "./schema";

const releaseIdSchema = z.uuid();

/** Published by someone, by archiving the experiment, or by the upgrade that ended per-day classes. */
export const RELEASE_KINDS = ["published", "archived", "upgraded"] as const;

const releaseFields = {
  label: z
    .string()
    .trim()
    .min(1, "A release needs a label")
    .max(120, "A release label must be at most 120 characters"),
  note: z
    .string()
    .trim()
    .max(2000, "A release note must be at most 2000 characters"),
};

export const releaseRequestSchema = experimentRefSchema.extend({
  label: releaseFields.label,
  note: releaseFields.note.default(""),
});

export type ReleaseRequest = z.infer<typeof releaseRequestSchema>;

export const releaseRefSchema = experimentRefSchema.extend({
  release: releaseIdSchema,
});

export type ReleaseRef = z.infer<typeof releaseRefSchema>;

/** One kept result of an experiment. Neither it nor what it froze ever changes. */
export const resultReleaseSchema = z.strictObject({
  id: releaseIdSchema,
  experiment: experimentIdSchema,
  // Counts up from 1 within the experiment.
  version: z.int().min(1),
  kind: z.enum(RELEASE_KINDS),
  ...releaseFields,
  createdAt: timestampSchema,
  // The author's name at the time. Null when nobody published it by hand.
  createdBy: z.string().nullable(),
  effectiveVersionId: z.string().nullable(),
});

export type ResultRelease = z.infer<typeof resultReleaseSchema>;

export const releaseSheetRequestSchema = releaseRefSchema.extend(
  unitPageRequestSchema.omit({ query: true }).shape,
);

export type ReleaseSheetRequest = z.infer<typeof releaseSheetRequestSchema>;

/** A release read back: its design, its statistics, and its units a page at a time. */
export const releaseSheetSchema = resultSheetSchema.extend({
  release: resultReleaseSchema,
  summary: experimentSummarySchema,
});

export type ReleaseSheet = z.infer<typeof releaseSheetSchema>;

/** What an export says about the release it was made from. */
export type ReleaseStamp = Pick<
  ResultRelease,
  "version" | "kind" | "label" | "createdAt"
>;

/** `after` is null to compare with the experiment as it reads now. */
export const releaseComparisonRequestSchema = experimentRefSchema.extend({
  before: releaseIdSchema,
  after: releaseIdSchema.nullable(),
});

export type ReleaseComparisonRequest = z.infer<
  typeof releaseComparisonRequestSchema
>;

/** How many cells an answer lists when the reader takes it whole. */
export const LISTED_CELL_CHANGES = 200;
