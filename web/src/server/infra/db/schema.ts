import { eq, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  pgView,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  type BoxDelta,
  operationStatuses,
  proposalKinds,
  type SemanticOp,
  scanStatuses,
} from "../../../domain/annotation/changesets";
import type { AnnotationDocument } from "../../../domain/annotation/schema";
import {
  ANNOTATION_RUN_STATUSES,
  type AnnotationDefinition,
} from "../../../domain/annotation-runs/schema";
import type { RegionProposal } from "../../../domain/annotation-runs/tasks";
import type { DetectionResult } from "../../../domain/detection/schema";
import { CULTURE_EVENT_TYPES } from "../../../domain/experiments/culture-events";
import {
  BASELINE_MODES,
  MAX_INITIAL_COUNT,
} from "../../../domain/experiments/measurement";
import type { ReleaseSnapshot } from "../../../domain/experiments/release-snapshot";
import { RELEASE_KINDS } from "../../../domain/experiments/releases";
import type { TreatmentFactor } from "../../../domain/experiments/schema";
import type {
  DishAnalysis,
  DishCircle,
  DishOverride,
  ImageCoverage,
} from "../../../domain/images/coverage";
import type { ImageRegion } from "../../../domain/images/geometry";
import type { RuntimeDescriptor } from "../../../domain/inference/schema";
import type { InferenceFailure } from "../../../domain/inference/tasks";
import { MODEL_AREAS } from "../../../domain/models/area";
import type { ModelBundle } from "../../../domain/models/bundle";
import { MAX_CLASSES, type Tally } from "../../../domain/models/classes";
import type {
  ModelAnnotation,
  ModelArtifact,
  ModelVersion,
} from "../../../domain/models/schema";
import type { ExternalCorpus } from "../../../domain/training/history";
import type { TrainingPresetId } from "../../../domain/training/recipes";
import {
  IMAGE_SPLITS,
  TRAINING_ATTEMPT_OUTCOMES,
  TRAINING_PHASES,
  TRAINING_RUN_STATUSES,
  type TrainingCheckpoint,
  type TrainingRecipe,
} from "../../../domain/training/schema";
import type {
  ActiveWork,
  WorkerHardware,
} from "../../../domain/workers/schema";
import { users } from "./auth-schema";
import { instant } from "./columns";

export * from "./auth-schema";

const namesClasses = (column: AnyPgColumn) =>
  sql`jsonb_typeof(${column}) = 'array' and jsonb_array_length(${column}) > 0`;

const isDigest = (column: AnyPgColumn) => sql`${column} ~ '^[0-9a-f]{64}$'`;

const isInitialCount = (column: AnyPgColumn) =>
  sql`${column} between 1 and ${sql.raw(String(MAX_INITIAL_COUNT))}`;

export const models = pgTable(
  "models",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    classes: jsonb("classes").$type<string[]>().notNull(),
    numeratorClasses: jsonb("numerator_classes").$type<string[]>().notNull(),
    denominatorClasses: jsonb("denominator_classes")
      .$type<string[]>()
      .notNull(),
    area: text("area", { enum: MODEL_AREAS }).notNull(),
    annotation: jsonb("annotation").$type<ModelAnnotation>().notNull(),
    currentVersionId: text("current_version_id"),
  },
  (table) => [
    foreignKey({
      columns: [table.currentVersionId, table.id],
      foreignColumns: [modelVersions.id, modelVersions.modelId],
    }),
    check("models_area_check", sql`${table.area} in ('image', 'dish')`),
    check(
      "models_classes_check",
      sql`jsonb_typeof(${table.classes}) = 'array' and jsonb_array_length(${table.classes}) between 1 and ${sql.raw(String(MAX_CLASSES))}`,
    ),
    check(
      "models_numerator_classes_check",
      namesClasses(table.numeratorClasses),
    ),
    check(
      "models_denominator_classes_check",
      namesClasses(table.denominatorClasses),
    ),
  ],
);

export const modelVersions = pgTable(
  "model_versions",
  {
    id: text("id").primaryKey(),
    modelId: text("model_id")
      .notNull()
      .references((): AnyPgColumn => models.id),
    classes: jsonb("classes").$type<string[]>().notNull(),
    createdAt: instant("created_at"),
    source: jsonb("source").$type<ModelVersion["source"]>().notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    artifact: jsonb("artifact").$type<ModelArtifact>(),
    trainingRecordId: text("training_record_id"),
    selectedEpoch: integer("selected_epoch"),
    weightsKey: text("weights_key"),
    trainingAttempt: integer("training_attempt"),
  },
  (table) => [
    foreignKey({
      name: "model_versions_training_record_fk",
      columns: [table.trainingRecordId, table.modelId],
      foreignColumns: [trainingRecords.id, trainingRecords.modelId],
    }).onDelete("restrict"),
    index("model_versions_weights_idx").on(table.weightsKey),
    index("model_versions_record_idx").on(table.trainingRecordId),
    index("model_versions_model_idx").on(table.modelId, table.createdAt),
    unique("model_versions_id_model").on(table.id, table.modelId),
    unique("model_versions_training_output").on(
      table.id,
      table.trainingRecordId,
      table.trainingAttempt,
    ),
    check(
      "model_versions_delivery_check",
      sql`(${table.artifact} is null) = (${table.weightsKey} is null) and (${table.artifact} is null) = (${table.trainingRecordId} is null)`,
    ),
    check(
      "model_versions_source_check",
      sql`case ${table.source}->>'kind'
      when 'retired' then ${table.artifact} is null and ${table.trainingAttempt} is null
      when 'import' then ${table.artifact} is not null and ${table.trainingAttempt} is null
      when 'training_run' then coalesce(${table.artifact} is not null and ${table.trainingAttempt} is not null and ${table.trainingAttempt} > 0 and ${table.trainingRecordId} = ${table.source}->>'trainingRunId' and ${table.trainingAttempt} = (${table.source}->>'trainingAttempt')::int, false)
      else false end`,
    ),
    check(
      "model_versions_artifact_check",
      sql`${table.artifact} is null or coalesce(${table.artifact}->>'kind' = 'ultralytics' and ${table.artifact}->>'digest' ~ '^[0-9a-f]{64}$' and ${table.artifact}->'weights'->>'digest' ~ '^[0-9a-f]{64}$' and (${table.artifact}->'weights'->>'bytes')::bigint > 0, false)`,
    ),
    check(
      "model_versions_selected_epoch_check",
      sql`${table.selectedEpoch} is null or (${table.artifact} is not null and ${table.selectedEpoch} between 1 and coalesce((${table.artifact}->'training'->'parameters'->>'epochs')::integer,0))`,
    ),
  ],
);

export const modelUploads = pgTable(
  "model_uploads",
  {
    id: text("id").primaryKey(),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    bundle: jsonb("bundle").$type<ModelBundle>().notNull(),
    weightsKey: text("weights_key").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    artifactDigest: text("artifact_digest"),
    versionId: text("version_id").references(() => modelVersions.id),
  },
  (t) => [index("model_uploads_expiry_idx").on(t.expiresAt)],
);

export const modelSampleTags = pgTable(
  "model_sample_tags",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id, { onDelete: "cascade" }),
    createdAt: instant("created_at"),
  },
  (table) => [
    unique("model_sample_tags_id_model").on(table.id, table.modelId),
    uniqueIndex("model_sample_tags_name").on(
      table.modelId,
      sql`lower(${table.name})`,
    ),
    check(
      "model_sample_tags_name_check",
      sql`${table.name} = btrim(${table.name}) and length(${table.name}) between 1 and 80`,
    ),
  ],
);

// Unreferenced images are unclaimed uploads; `receivedAt` bounds the GC grace window.
export const images = pgTable(
  "images",
  {
    id: text("id").primaryKey(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
    dishOverride: jsonb("dish_override").$type<DishOverride | null>(),
    dishAnalysis: jsonb("dish_analysis").$type<DishAnalysis>(),
    dishAnalysisAttemptedAt: timestamp("dish_analysis_attempted_at", {
      withTimezone: true,
      mode: "date",
    }),
    // Framing key of the override or analysis beside it. An analysis from an older recipe
    // keeps its key, so readers go through `dishFramingKey` rather than this column.
    dishFramingDigest: text("dish_framing_digest"),
    unclear: boolean("unclear").notNull().default(false),
    receivedAt: instant("received_at"),
  },
  (table) => [
    check("images_id_check", isDigest(table.id)),
    check("images_bytes_check", sql`${table.bytes} > 0`),
    check(
      "images_analysis_check",
      sql`${table.dishAnalysis} is null or (
      jsonb_typeof(${table.dishAnalysis}) = 'object'
      and ${table.dishAnalysis} ?& array['recipe', 'circle']
      and jsonb_typeof(${table.dishAnalysis}->'recipe') = 'string'
      and (${table.dishAnalysis}->>'recipe') ~ '^[a-f0-9]{64}$'
      and (${table.dishAnalysis}->'circle' = 'null'::jsonb or (
        jsonb_typeof(${table.dishAnalysis}->'circle') = 'object'
        and ${table.dishAnalysis}->'circle' ?& array['x', 'y', 'radius']
        and jsonb_typeof(${table.dishAnalysis}->'circle'->'x') = 'number'
        and jsonb_typeof(${table.dishAnalysis}->'circle'->'y') = 'number'
        and jsonb_typeof(${table.dishAnalysis}->'circle'->'radius') = 'number'
        and (${table.dishAnalysis}->'circle'->>'x')::double precision >= 0
        and (${table.dishAnalysis}->'circle'->>'x')::double precision < ${table.width}
        and (${table.dishAnalysis}->'circle'->>'y')::double precision >= 0
        and (${table.dishAnalysis}->'circle'->>'y')::double precision < ${table.height}
        and (${table.dishAnalysis}->'circle'->>'radius')::double precision > 0
      ))
    )`,
    ),
    check(
      "images_dish_framing_check",
      sql`(${table.dishFramingDigest} is null) = (${table.dishOverride} is null and ${table.dishAnalysis} is null)
      and (${table.dishFramingDigest} = 'full' or ${table.dishFramingDigest} ~ '^[0-9a-f]{64}$')`,
    ),
    check("images_size_check", sql`${table.width} > 0 and ${table.height} > 0`),
    index("images_received_idx").on(table.receivedAt),
    index("images_analysis_attempted_idx").on(
      table.dishAnalysisAttemptedAt.asc().nullsFirst(),
      table.id,
    ),
  ],
);

/**
 * The culture dish a photograph shows: that of the first unit it was given to. `images` says which bytes
 * are stored, and forgets them once nothing refers to them. This is a fact about the content, so it
 * names a digest without referring to the image, and holds when the same photograph is uploaded again.
 * One that was never on a unit has no row.
 */
export const imageDishes = pgTable(
  "image_dishes",
  {
    imageId: text("image_id").primaryKey(),
    dishId: uuid("dish_id").notNull(),
  },
  (table) => [
    check("image_dishes_image_id_check", isDigest(table.imageId)),
    index("image_dishes_dish_idx").on(table.dishId),
  ],
);

export const modelSamples = pgTable(
  "model_samples",
  {
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    filename: text("filename").notNull(),
    addedAt: instant("added_at"),
    split: text("split", { enum: IMAGE_SPLITS }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.modelId, table.imageId] }),
    index("model_samples_image_idx").on(table.imageId),
    index("model_samples_split_idx").on(table.modelId, table.split),
    check("model_samples_split_check", sql`${table.split} in ('train', 'val')`),
  ],
);

export const modelSampleTagItems = pgTable(
  "model_sample_tag_items",
  {
    tagId: uuid("tag_id").notNull(),
    modelId: text("model_id").notNull(),
    imageId: text("image_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tagId, table.imageId] }),
    foreignKey({
      name: "tag_items_tag_fk",
      columns: [table.tagId, table.modelId],
      foreignColumns: [modelSampleTags.id, modelSampleTags.modelId],
    }).onDelete("cascade"),
    foreignKey({
      name: "tag_items_sample_fk",
      columns: [table.modelId, table.imageId],
      foreignColumns: [modelSamples.modelId, modelSamples.imageId],
    }).onDelete("cascade"),
    index("tag_items_sample_idx").on(table.modelId, table.imageId),
  ],
);

/**
 * The experiments a model draws samples from: every photograph they count, once confirmed.
 * An experiment cannot be deleted while it is one, nor change model, since the key holds the model too.
 */
export const modelSampleSources = pgTable(
  "model_sample_sources",
  {
    modelId: text("model_id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.modelId, table.experimentId] }),
    foreignKey({
      name: "model_sample_sources_experiment_fk",
      columns: [table.experimentId, table.modelId],
      foreignColumns: [experiments.id, experiments.modelId],
    }).onDelete("restrict"),
    index("model_sample_sources_experiment_idx").on(table.experimentId),
  ],
);

/**
 * Photographs taken out of a model's samples by hand. No source ever puts one back, not even one that
 * was collected and uploaded again: like `imageDishes`, this names a digest and not a stored image.
 */
export const modelSampleRemovals = pgTable(
  "model_sample_removals",
  {
    modelId: text("model_id")
      .notNull()
      .references(() => models.id, { onDelete: "cascade" }),
    imageId: text("image_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.modelId, table.imageId] }),
    check("model_sample_removals_image_id_check", isDigest(table.imageId)),
  ],
);

export const inferenceOutcomes = pgTable(
  "inference_outcomes",
  {
    imageId: text("image_id")
      .notNull()
      .references(() => images.id, { onDelete: "cascade" }),
    modelVersionId: text("model_version_id")
      .notNull()
      .references(() => modelVersions.id),
    // The framing the version read. The row is fresh while it equals the image's current one.
    framingDigest: text("framing_digest").notNull(),
    document: jsonb("document").$type<DetectionResult>().notNull(),
    tally: jsonb("tally")
      .$type<Tally>()
      .notNull()
      .generatedAlwaysAs(sql`document_tally(document)`),
    recordedAt: instant("recorded_at"),
  },
  (table) => [
    primaryKey({ columns: [table.imageId, table.modelVersionId] }),
    index("inference_outcomes_version_idx").on(table.modelVersionId),
    check(
      "inference_outcomes_document_check",
      sql`document->'image'->>'digest' = ${table.imageId} and document->'producer'->>'modelVersionId' = ${table.modelVersionId}`,
    ),
    check(
      "inference_outcomes_framing_check",
      sql`${table.framingDigest} in ('full', 'legacy') or ${table.framingDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "inference_outcomes_shape_check",
      sql`document ? 'instances' and not document ? 'error'`,
    ),
  ],
);

/** Points at the revision that speaks for an image and model. Read it through `annotationHeads`. */
export const annotations = pgTable(
  "annotations",
  {
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    revisionId: uuid("revision_id").notNull(),
  },
  (table) => [
    index("annotations_model_idx").on(table.modelId),
    primaryKey({ columns: [table.imageId, table.modelId] }),
    foreignKey({
      name: "annotation_head_subject_fk",
      columns: [table.revisionId, table.imageId, table.modelId],
      foreignColumns: [
        annotationRevisions.id,
        annotationRevisions.imageId,
        annotationRevisions.modelId,
      ],
    }),
  ],
);

export const annotationChangesets = pgTable(
  "annotation_changesets",
  {
    id: uuid("id").primaryKey(),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    title: text("title").notNull(),
    actor: text("actor").notNull(),
    frozen: boolean("frozen").notNull().default(false),
    createdAt: instant("created_at"),
  },
  (t) => [
    index("changesets_model_frozen_created_idx").on(
      t.modelId,
      t.frozen,
      t.createdAt,
    ),
  ],
);
export const changesetImages = pgTable(
  "annotation_changeset_images",
  {
    changesetId: uuid("changeset_id")
      .notNull()
      .references(() => annotationChangesets.id, { onDelete: "cascade" }),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    baseRevisionId: uuid("base_revision_id").references(
      () => annotationRevisions.id,
    ),
    kind: text("kind", { enum: proposalKinds }).notNull(),
    scanStatus: text("scan_status", {
      enum: scanStatuses,
    }),
    confirmedRevisionId: uuid("confirmed_revision_id").references(
      () => annotationRevisions.id,
    ),
  },
  (t) => [
    index("changeset_images_image_idx").on(t.imageId),
    primaryKey({ columns: [t.changesetId, t.imageId] }),
    // A scan confirmed from an edited canvas owns no revision, so its receipt stays null.
    check(
      "changeset_image_state_check",
      sql`case ${t.kind}
        when 'patch' then ${t.scanStatus} is null and ${t.confirmedRevisionId} is null
        when 'scan' then ${t.scanStatus} is not null and ${t.scanStatus} in ('pending', 'confirmed', 'rejected', 'superseded', 'reverted') and (${t.scanStatus} in ('confirmed', 'reverted') or ${t.confirmedRevisionId} is null)
        else false
      end`,
    ),
  ],
);
export const changesetOps = pgTable(
  "annotation_changeset_ops",
  {
    id: uuid("id").primaryKey(),
    position: serial("position").notNull(),
    changesetId: uuid("changeset_id").notNull(),
    imageId: text("image_id").notNull(),
    op: jsonb("op").$type<SemanticOp>().notNull(),
    delta: jsonb("delta").$type<BoxDelta>().notNull(),
    appliedRevisionId: uuid("applied_revision_id").references(
      () => annotationRevisions.id,
    ),
    appliedDelta: jsonb("applied_delta").$type<BoxDelta>(),
    status: text("status", {
      enum: operationStatuses,
    })
      .notNull()
      .default("pending"),
    decidedBy: text("decided_by"),
    /** Why a pending operation cannot apply as it stands. Derived on every image commit. */
    conflict: text("conflict"),
    /** Why a settled operation ended as it did, or why its revert was refused. Never derived. */
    resolutionReason: text("resolution_reason"),
  },
  (t) => [
    foreignKey({
      columns: [t.changesetId, t.imageId],
      foreignColumns: [changesetImages.changesetId, changesetImages.imageId],
    }).onDelete("cascade"),
    index("changeset_ops_changeset_idx").on(t.changesetId),
    index("changeset_ops_revision_idx").on(t.appliedRevisionId),
    index("changeset_ops_image").on(t.imageId, t.status),
    check(
      "changeset_op_state_check",
      sql`case ${t.status}
        when 'pending' then ${t.appliedRevisionId} is null and ${t.appliedDelta} is null and ${t.decidedBy} is null and ${t.resolutionReason} is null
        when 'applied' then ${t.appliedRevisionId} is not null and ${t.appliedDelta} is not null and ${t.decidedBy} is not null and ${t.conflict} is null
        when 'rejected' then ${t.appliedRevisionId} is null and ${t.appliedDelta} is null and ${t.decidedBy} is not null and ${t.conflict} is null
        when 'reverted' then ${t.appliedRevisionId} is not null and ${t.appliedDelta} is not null and ${t.decidedBy} is not null and ${t.conflict} is null
        else false
      end`,
    ),
  ],
);
export const annotationRevisions = pgTable(
  "annotation_revisions",
  {
    id: uuid("id").primaryKey(),
    sequence: serial("sequence").notNull(),
    parentRevisionId: uuid("parent_revision_id"),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    actor: text("actor").notNull(),
    source: text("source", {
      enum: ["human", "import", "revert"],
    }).notNull(),
    changesetId: uuid("changeset_id").references(() => annotationChangesets.id),
    beforeComplete: boolean("before_complete").notNull(),
    complete: boolean("complete").notNull(),
    ops: jsonb("ops").$type<SemanticOp[]>().notNull(),
    delta: jsonb("delta").$type<BoxDelta>().notNull(),
    document: jsonb("document").$type<AnnotationDocument>().notNull(),
    tally: jsonb("tally")
      .$type<Tally>()
      .notNull()
      .generatedAlwaysAs(sql`document_tally(document)`),
    createdAt: instant("created_at"),
  },
  (t) => [
    index("annotation_revisions_model_idx").on(t.modelId),
    index("annotation_revisions_changeset_idx").on(t.changesetId),
    index("revision_history").on(t.imageId, t.modelId, t.sequence),
    unique("revision_one_child").on(t.parentRevisionId),
    unique("revision_subject").on(t.id, t.imageId, t.modelId),
    foreignKey({
      name: "revision_parent_subject_fk",
      columns: [t.parentRevisionId, t.imageId, t.modelId],
      foreignColumns: [t.id, t.imageId, t.modelId],
    }),
    check("revision_source", sql`${t.source} in ('human','import','revert')`),
    check(
      "revision_document_image",
      sql`document->'image'->>'digest' = ${t.imageId}`,
    ),
  ],
);

/** The revision each head points at. */
export const annotationHeads = pgView("annotation_heads").as((db) =>
  db
    .select({
      imageId: annotations.imageId,
      modelId: annotations.modelId,
      revisionId: annotations.revisionId,
      complete: annotationRevisions.complete,
      document: annotationRevisions.document,
      tally: annotationRevisions.tally,
    })
    .from(annotations)
    .innerJoin(
      annotationRevisions,
      eq(annotationRevisions.id, annotations.revisionId),
    ),
);

export const experiments = pgTable(
  "experiments",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    plantMaterial: text("plant_material").notNull(),
    explantType: text("explant_type").notNull(),
    baseMedium: text("base_medium").notNull(),
    notes: text("notes").notNull(),
    inoculatedOn: date("inoculated_on", { mode: "string" }).notNull(),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    pinnedVersionId: text("pinned_version_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true, mode: "date" }),
    // The result an archived experiment reads until it is reopened. Null when it had no records.
    archivedReleaseId: uuid("archived_release_id"),
    countsUnclear: boolean("counts_unclear").notNull().default(false),
    numeratorClasses: jsonb("numerator_classes").$type<string[]>().notNull(),
    baselineMode: text("baseline_mode", { enum: BASELINE_MODES }).notNull(),
    denominatorClasses: jsonb("denominator_classes").$type<string[]>(),
    defaultInitialCount: integer("default_initial_count"),
    createdAt: instant("created_at"),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "experiments_pinned_version_fk",
      columns: [table.pinnedVersionId, table.modelId],
      foreignColumns: [modelVersions.id, modelVersions.modelId],
    }),
    foreignKey({
      name: "experiments_archived_release_fk",
      columns: [table.archivedReleaseId, table.id],
      foreignColumns: [
        experimentResultReleases.id,
        experimentResultReleases.experimentId,
      ],
    }),
    check(
      "experiments_archived_release_check",
      sql`${table.archivedReleaseId} is null or ${table.archivedAt} is not null`,
    ),
    index("experiments_model_idx").on(table.modelId),
    index("experiments_archived_idx").on(table.archivedAt),
    unique("experiments_id_inoculated").on(table.id, table.inoculatedOn),
    unique("experiments_id_model").on(table.id, table.modelId),
    uniqueIndex("experiments_name").on(sql`lower(${table.name})`),
    check(
      "experiments_name_check",
      sql`${table.name} = btrim(${table.name}) and length(${table.name}) between 1 and 120`,
    ),
    check(
      "experiments_plant_material_check",
      sql`${table.plantMaterial} = btrim(${table.plantMaterial}) and length(${table.plantMaterial}) <= 120`,
    ),
    check(
      "experiments_explant_type_check",
      sql`${table.explantType} = btrim(${table.explantType}) and length(${table.explantType}) <= 120`,
    ),
    check(
      "experiments_base_medium_check",
      sql`${table.baseMedium} = btrim(${table.baseMedium}) and length(${table.baseMedium}) <= 200`,
    ),
    check(
      "experiments_notes_check",
      sql`${table.notes} = btrim(${table.notes}) and length(${table.notes}) <= 2000`,
    ),
    check(
      "experiments_numerator_classes_check",
      namesClasses(table.numeratorClasses),
    ),
    // One shape per baseline mode. A visible proportion is part of its own denominator.
    check(
      "experiments_measurement_check",
      sql`case ${table.baselineMode}
        when 'measured_day' then ${table.denominatorClasses} is not null and ${namesClasses(table.denominatorClasses)} and ${table.defaultInitialCount} is null
        when 'fixed_count' then ${table.denominatorClasses} is null and ${table.defaultInitialCount} is not null and ${isInitialCount(table.defaultInitialCount)}
        when 'same_day' then ${table.denominatorClasses} is not null and ${namesClasses(table.denominatorClasses)} and ${table.denominatorClasses} @> ${table.numeratorClasses} and ${table.defaultInitialCount} is null
        else false
      end`,
    ),
  ],
);

export const experimentTreatments = pgTable(
  "experiment_treatments",
  {
    experimentId: uuid("experiment_id")
      .notNull()
      .references(() => experiments.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    factor: jsonb("factor").$type<TreatmentFactor>(),
    note: text("note").notNull(),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.experimentId, table.id] }),
    uniqueIndex("experiment_treatments_name").on(
      table.experimentId,
      sql`lower(${table.name})`,
    ),
    unique("experiment_treatments_position").on(
      table.experimentId,
      table.position,
    ),
    check(
      "experiment_treatments_name_check",
      sql`${table.name} = btrim(${table.name}) and length(${table.name}) between 1 and 120`,
    ),
    check(
      "experiment_treatments_note_check",
      sql`${table.note} = btrim(${table.note}) and length(${table.note}) <= 1000`,
    ),
    check(
      "experiment_treatments_factor_check",
      sql`${table.factor} is null or (
        jsonb_typeof(${table.factor}) = 'object'
        and coalesce(${table.factor}->>'name', '') <> ''
        and coalesce(${table.factor}->>'level', '') <> ''
        and (${table.factor}->>'unit') is not null
      )`,
    ),
    check("experiment_treatments_position_check", sql`${table.position} >= 1`),
  ],
);

export const experimentObservations = pgTable(
  "experiment_observations",
  {
    experimentId: uuid("experiment_id").notNull(),
    id: uuid("id").notNull(),
    inoculatedOn: date("inoculated_on", { mode: "string" }).notNull(),
    observedOn: date("observed_on", { mode: "string" }).notNull(),
    note: text("note").notNull(),
    // What the day counted while days could differ. Only `upgradeLegacyResults` reads it, once, and
    // clears it; every day recorded since leaves it null.
    legacyCountedClasses: jsonb("legacy_counted_classes").$type<string[]>(),
    createdAt: instant("created_at"),
  },
  (table) => [
    primaryKey({ columns: [table.experimentId, table.id] }),
    foreignKey({
      columns: [table.experimentId, table.inoculatedOn],
      foreignColumns: [experiments.id, experiments.inoculatedOn],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    unique("experiment_observations_day").on(
      table.experimentId,
      table.observedOn,
    ),
    check(
      "experiment_observations_note_check",
      sql`${table.note} = btrim(${table.note}) and length(${table.note}) <= 500`,
    ),
    check(
      "experiment_observations_legacy_classes_check",
      sql`${table.legacyCountedClasses} is null or (${namesClasses(table.legacyCountedClasses)})`,
    ),
    check(
      "experiment_observations_date_check",
      sql`${table.observedOn} >= ${table.inoculatedOn}`,
    ),
  ],
);

export const experimentUnits = pgTable(
  "experiment_units",
  {
    experimentId: uuid("experiment_id")
      .notNull()
      .references(() => experiments.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    code: text("code").notNull(),
    // Natural-sort key generated by `unit_code_order` (migration 0011), compared bytewise with `collate "C"`.
    codeOrder: text("code_order")
      .notNull()
      .generatedAlwaysAs(sql`unit_code_order(code)`),
    treatmentId: uuid("treatment_id").notNull(),
    // Read under `measured_day`; null falls back to the experiment's first observation.
    baselineObservationId: uuid("baseline_observation_id"),
    // Read under `fixed_count`; null falls back to the experiment's default initial count.
    initialCount: integer("initial_count"),
    // The culture dish the unit is: its own id, until one photograph shows it to be another unit's
    // dish too. Units then share the smallest id, across experiments, and never part again.
    dishId: uuid("dish_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.experimentId, table.id] }),
    foreignKey({
      name: "experiment_units_baseline_observation_fk",
      columns: [table.experimentId, table.baselineObservationId],
      foreignColumns: [
        experimentObservations.experimentId,
        experimentObservations.id,
      ],
    }),
    uniqueIndex("experiment_units_code").on(
      table.experimentId,
      sql`lower(${table.code})`,
    ),
    foreignKey({
      columns: [table.experimentId, table.treatmentId],
      foreignColumns: [
        experimentTreatments.experimentId,
        experimentTreatments.id,
      ],
    }).onDelete("cascade"),
    index("experiment_units_treatment_idx").on(
      table.experimentId,
      table.treatmentId,
    ),
    index("experiment_units_dish_idx").on(table.dishId),
    check(
      "experiment_units_code_check",
      sql`${table.code} = btrim(${table.code}) and length(${table.code}) between 1 and 60`,
    ),
    check(
      "experiment_units_initial_count_check",
      sql`${table.initialCount} is null or ${isInitialCount(table.initialCount)}`,
    ),
  ],
);

export const experimentCultureEvents = pgTable(
  "experiment_culture_events",
  {
    experimentId: uuid("experiment_id").notNull(),
    id: uuid("id").notNull(),
    unitId: uuid("unit_id").notNull(),
    observationId: uuid("observation_id").notNull(),
    type: text("type", { enum: CULTURE_EVENT_TYPES }).notNull(),
    recordedAt: instant("recorded_at"),
    recordedBy: text("recorded_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    primaryKey({ columns: [table.experimentId, table.id] }),
    foreignKey({
      columns: [table.experimentId, table.unitId],
      foreignColumns: [experimentUnits.experimentId, experimentUnits.id],
    }),
    foreignKey({
      columns: [table.experimentId, table.observationId],
      foreignColumns: [
        experimentObservations.experimentId,
        experimentObservations.id,
      ],
    }),
    uniqueIndex("experiment_culture_events_one_kind").on(
      table.experimentId,
      table.unitId,
      table.observationId,
      table.type,
    ),
    uniqueIndex("experiment_culture_events_one_terminal")
      .on(table.experimentId, table.unitId)
      .where(sql`${table.type} in ('discarded', 'harvested', 'missing')`),
    index("experiment_culture_events_observation_idx").on(
      table.experimentId,
      table.observationId,
    ),
    check(
      "experiment_culture_events_type_check",
      sql`${table.type} in ('contaminated', 'nonviable', 'discarded', 'harvested', 'missing')`,
    ),
  ],
);

export const experimentObservationImages = pgTable(
  "experiment_observation_images",
  {
    experimentId: uuid("experiment_id").notNull(),
    id: uuid("id").notNull(),
    unitId: uuid("unit_id").notNull(),
    observationId: uuid("observation_id").notNull(),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    filename: text("filename").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.experimentId, table.id] }),
    foreignKey({
      columns: [table.experimentId, table.unitId],
      foreignColumns: [experimentUnits.experimentId, experimentUnits.id],
    }),
    foreignKey({
      columns: [table.experimentId, table.observationId],
      foreignColumns: [
        experimentObservations.experimentId,
        experimentObservations.id,
      ],
    }),
    unique("experiment_observation_images_cell").on(
      table.experimentId,
      table.unitId,
      table.observationId,
    ),
    unique("experiment_observation_images_image").on(
      table.experimentId,
      table.imageId,
    ),
    index("experiment_observation_images_observation_idx").on(
      table.experimentId,
      table.observationId,
    ),
    index("experiment_observation_images_image_idx").on(table.imageId),
  ],
);

/**
 * What archived experiments pinned before archiving published a release. `upgradeLegacyResults` turns
 * it into releases before the application first starts and empties it. Nothing else reads it.
 */
export const legacyArchivedImagePins = pgTable(
  "legacy_archived_image_pins",
  {
    experimentId: uuid("experiment_id").notNull(),
    observationImageId: uuid("observation_image_id").notNull(),
    modelId: text("model_id").notNull(),
    imageId: text("image_id").notNull(),
    // The confirmed annotation, or null when the image had none.
    revisionId: uuid("revision_id"),
    detection: jsonb("detection").$type<DetectionResult>(),
    detectionTally: jsonb("detection_tally")
      .$type<Tally>()
      .generatedAlwaysAs(sql`document_tally(detection)`),
    unclear: boolean("unclear").notNull(),
  },
  (table) => [
    primaryKey({
      name: "legacy_archived_pins_pk",
      columns: [table.experimentId, table.observationImageId],
    }),
    foreignKey({
      name: "archived_pins_observation_image_fk",
      columns: [table.experimentId, table.observationImageId],
      foreignColumns: [
        experimentObservationImages.experimentId,
        experimentObservationImages.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "archived_pins_revision_fk",
      columns: [table.revisionId, table.imageId, table.modelId],
      foreignColumns: [
        annotationRevisions.id,
        annotationRevisions.imageId,
        annotationRevisions.modelId,
      ],
    }),
    index("legacy_archived_image_pins_image_idx").on(table.imageId),
    check(
      "archived_pins_detection_check",
      sql`${table.detection} is null or detection->'image'->>'digest' = ${table.imageId}`,
    ),
  ],
);

/**
 * Every count someone entered by hand for a unit on a day, and every time one was withdrawn (a null
 * tally). Immutable: a correction adds a revision whose parent is the one it replaces. A trigger asks
 * for a unit and a day that exist, and nothing refers to them afterwards: the history outlives both, and
 * goes only with an experiment that can be deleted.
 */
export const experimentManualReadingRevisions = pgTable(
  "experiment_manual_reading_revisions",
  {
    id: uuid("id").primaryKey(),
    sequence: serial("sequence").notNull(),
    parentRevisionId: uuid("parent_revision_id"),
    experimentId: uuid("experiment_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    observationId: uuid("observation_id").notNull(),
    tally: jsonb("tally").$type<Tally>(),
    recordedAt: instant("recorded_at"),
    // The author's name when it was recorded, so deleting the account changes no history.
    recordedBy: text("recorded_by"),
  },
  (table) => [
    unique("manual_revision_one_child").on(table.parentRevisionId),
    unique("manual_revision_subject").on(
      table.id,
      table.experimentId,
      table.unitId,
      table.observationId,
    ),
    // With one root and at most one child each, a cell's revisions form a single line.
    uniqueIndex("manual_revision_one_root")
      .on(table.experimentId, table.unitId, table.observationId)
      .where(sql`${table.parentRevisionId} is null`),
    index("manual_revision_history").on(
      table.experimentId,
      table.unitId,
      table.observationId,
      table.sequence,
    ),
    // Whole cells here too, so that a planner without statistics finds one through either index.
    index("manual_revision_observation_idx").on(
      table.experimentId,
      table.observationId,
      table.unitId,
      table.sequence,
    ),
    foreignKey({
      name: "manual_revision_parent_subject_fk",
      columns: [
        table.parentRevisionId,
        table.experimentId,
        table.unitId,
        table.observationId,
      ],
      foreignColumns: [
        table.id,
        table.experimentId,
        table.unitId,
        table.observationId,
      ],
    }),
    foreignKey({
      name: "manual_revision_experiment_fk",
      columns: [table.experimentId],
      foreignColumns: [experiments.id],
    }).onDelete("cascade"),
    // A trigger also refuses a parent that is not older.
    check(
      "manual_revision_parent_check",
      sql`${table.parentRevisionId} is distinct from ${table.id}`,
    ),
    check(
      "manual_revision_tally_check",
      sql`${table.tally} is null or jsonb_typeof(${table.tally}) = 'object'`,
    ),
  ],
);

/**
 * Which revision counts for a unit on a day: always the last one, unless that withdrew the count. Then
 * there is no row, and the unit and the day can be deleted again. A trigger on the revisions keeps this,
 * and another refuses every other write.
 */
export const experimentManualReadings = pgTable(
  "experiment_manual_readings",
  {
    experimentId: uuid("experiment_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    observationId: uuid("observation_id").notNull(),
    revisionId: uuid("revision_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.experimentId, table.unitId, table.observationId],
    }),
    foreignKey({
      columns: [table.experimentId, table.unitId],
      foreignColumns: [experimentUnits.experimentId, experimentUnits.id],
    }),
    foreignKey({
      columns: [table.experimentId, table.observationId],
      foreignColumns: [
        experimentObservations.experimentId,
        experimentObservations.id,
      ],
    }),
    foreignKey({
      name: "manual_reading_revision_fk",
      columns: [
        table.revisionId,
        table.experimentId,
        table.unitId,
        table.observationId,
      ],
      foreignColumns: [
        experimentManualReadingRevisions.id,
        experimentManualReadingRevisions.experimentId,
        experimentManualReadingRevisions.unitId,
        experimentManualReadingRevisions.observationId,
      ],
    }),
    index("experiment_manual_readings_observation_idx").on(
      table.experimentId,
      table.observationId,
    ),
  ],
);

/** The count that stands for each unit on each day it was counted by hand. */
export const manualReadingHeads = pgView("manual_reading_heads").as((db) =>
  db
    .select({
      experimentId: experimentManualReadings.experimentId,
      unitId: experimentManualReadings.unitId,
      observationId: experimentManualReadings.observationId,
      revisionId: experimentManualReadings.revisionId,
      tally: experimentManualReadingRevisions.tally,
      recordedAt: experimentManualReadingRevisions.recordedAt,
      recordedBy: experimentManualReadingRevisions.recordedBy,
    })
    .from(experimentManualReadings)
    .innerJoin(
      experimentManualReadingRevisions,
      eq(
        experimentManualReadingRevisions.id,
        experimentManualReadings.revisionId,
      ),
    ),
);

/**
 * One result kept for good: published by someone, by archiving the experiment, or by the upgrade that
 * ended per-day classes. Rows are only ever added, and an experiment with a release cannot be deleted.
 */
export const experimentResultReleases = pgTable(
  "experiment_result_releases",
  {
    id: uuid("id").primaryKey(),
    experimentId: uuid("experiment_id").notNull(),
    version: integer("version").notNull(),
    kind: text("kind", { enum: RELEASE_KINDS }).notNull(),
    label: text("label").notNull(),
    note: text("note").notNull().default(""),
    createdAt: instant("created_at"),
    // The author's name when it was published.
    createdBy: text("created_by"),
    effectiveVersionId: text("effective_version_id"),
    snapshot: jsonb("snapshot").$type<ReleaseSnapshot>().notNull(),
  },
  (table) => [
    foreignKey({
      name: "result_release_experiment_fk",
      columns: [table.experimentId],
      foreignColumns: [experiments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "result_release_model_version_fk",
      columns: [table.effectiveVersionId],
      foreignColumns: [modelVersions.id],
    }),
    unique("experiment_result_releases_version").on(
      table.experimentId,
      table.version,
    ),
    unique("experiment_result_releases_subject").on(
      table.id,
      table.experimentId,
    ),
    check(
      "experiment_result_releases_kind_check",
      sql`${table.kind} in ('published', 'archived', 'upgraded')`,
    ),
    check(
      "experiment_result_releases_version_check",
      sql`${table.version} >= 1`,
    ),
    check(
      "experiment_result_releases_label_check",
      sql`${table.label} = btrim(${table.label}) and length(${table.label}) between 1 and 120`,
    ),
    check(
      "experiment_result_releases_note_check",
      sql`${table.note} = btrim(${table.note}) and length(${table.note}) <= 2000`,
    ),
    check(
      "experiment_result_releases_snapshot_check",
      sql`coalesce(${table.snapshot}->'design'->'experiment'->>'id' = ${table.experimentId}::text, false)`,
    ),
  ],
);

/** Each photograph as a release read it. Keeps the image and the annotation for good. */
export const experimentResultReleaseImages = pgTable(
  "experiment_result_release_images",
  {
    releaseId: uuid("release_id").notNull(),
    imageId: text("image_id").notNull(),
    // The confirmed annotation, or null when the image had none.
    annotationRevisionId: uuid("annotation_revision_id"),
    // The effective version's detection, whose boxes can still be counted again.
    detection: jsonb("detection").$type<DetectionResult>(),
    detectionTally: jsonb("detection_tally")
      .$type<Tally>()
      .generatedAlwaysAs(sql`document_tally(detection)`),
    // The part of the photograph the detection read.
    framingDigest: text("framing_digest"),
    // Null for a model that reads whole photographs, and where no dish was found.
    dish: jsonb("dish").$type<DishCircle>(),
    unclear: boolean("unclear").notNull(),
  },
  (table) => [
    primaryKey({
      name: "result_release_images_pk",
      columns: [table.releaseId, table.imageId],
    }),
    // Deferred in the migration: photographs are kept before the snapshot worked out from them.
    foreignKey({
      name: "result_release_images_release_fk",
      columns: [table.releaseId],
      foreignColumns: [experimentResultReleases.id],
    }),
    foreignKey({
      name: "result_release_images_image_fk",
      columns: [table.imageId],
      foreignColumns: [images.id],
    }),
    foreignKey({
      name: "result_release_images_revision_fk",
      columns: [table.annotationRevisionId],
      foreignColumns: [annotationRevisions.id],
    }),
    index("experiment_result_release_images_image_idx").on(table.imageId),
    check(
      "result_release_images_detection_check",
      sql`${table.detection} is null or detection->'image'->>'digest' = ${table.imageId}`,
    ),
    check(
      "result_release_images_dish_check",
      sql`${table.dish} is null or (${table.dish}->'x' is not null and ${table.dish}->'y' is not null and ${table.dish}->'radius' is not null)`,
    ),
  ],
);

export const photoInbox = pgTable(
  "photo_inbox",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    filename: text("filename").notNull(),
    addedAt: instant("added_at"),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.imageId] }),
    index("photo_inbox_image_idx").on(table.imageId),
  ],
);

// `ownerId` is null for admin-enrolled shared workers and non-null for user-owned personal workers.
export const workers = pgTable(
  "workers",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    enrolledAt: instant("enrolled_at"),
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
  },
  (table) => [index("workers_owner_idx").on(table.ownerId)],
);

export const workerSessions = pgTable(
  "worker_sessions",
  {
    workerId: text("worker_id")
      .primaryKey()
      .references(() => workers.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    startedAt: instant("started_at"),
    runtime: jsonb("runtime").$type<RuntimeDescriptor>().notNull(),
    hardware: jsonb("hardware").$type<WorkerHardware>(),
    lastSeenAt: instant("last_seen_at"),
    leaseExpiresAt: instant("lease_expires_at"),
    // The work this session holds; null while idle.
    slot: jsonb("slot").$type<ActiveWork>(),
  },
  (table) => [
    index("worker_sessions_seen_idx").on(table.lastSeenAt),
    check(
      "worker_sessions_slot_check",
      sql`${table.slot} is null or coalesce(jsonb_typeof(slot->'attempt') = 'number' and case slot->>'kind'
        when 'inference' then jsonb_typeof(slot->'versionId') = 'string' and slot->>'digest' ~ '^[0-9a-f]{64}$'
        when 'training' then jsonb_typeof(slot->'runId') = 'string'
        else false
      end, false)`,
    ),
  ],
);

export const inferenceTasks = pgTable(
  "inference_tasks",
  {
    imageId: text("image_id")
      .notNull()
      .references(() => images.id, { onDelete: "cascade" }),
    modelVersionId: text("model_version_id")
      .notNull()
      .references(() => modelVersions.id, { onDelete: "cascade" }),
    status: text("status", {
      enum: ["queued", "running", "succeeded", "failed"],
    }).notNull(),
    attempt: integer("attempt").notNull().default(0),
    attemptsInCycle: integer("attempts_in_cycle").notNull().default(0),
    createdAt: instant("created_at"),
    availableAt: instant("available_at"),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    error: text("error"),
  },
  (t) => [
    primaryKey({ columns: [t.imageId, t.modelVersionId] }),
    index("inference_tasks_ready_idx").on(t.status, t.availableAt),
    check(
      "inference_tasks_attempt_check",
      sql`${t.attempt} >= ${t.attemptsInCycle} and ${t.attemptsInCycle} >= 0`,
    ),
    check(
      "inference_tasks_state_check",
      sql`case ${t.status}
    when 'queued' then ${t.finishedAt} is null
    when 'running' then ${t.finishedAt} is null and ${t.attempt} > 0
    when 'succeeded' then ${t.finishedAt} is not null and ${t.error} is null
    when 'failed' then ${t.finishedAt} is not null and length(${t.error}) > 0
    else false end`,
    ),
  ],
);

export const inferenceAttempts = pgTable(
  "inference_attempts",
  {
    imageId: text("image_id").notNull(),
    modelVersionId: text("model_version_id").notNull(),
    attempt: integer("attempt").notNull(),
    // Intentionally no FK to `workers` so execution history survives worker unenrollment.
    workerId: text("worker_id").notNull(),
    sessionId: text("session_id").notNull(),
    // Fixed at claim: the coverage the worker was sent and the key its result is stored under.
    coverage: jsonb("coverage").$type<ImageCoverage>(),
    framingDigest: text("framing_digest").notNull(),
    startedAt: instant("started_at"),
    deadlineAt: instant("deadline_at"),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    status: text("status", {
      enum: ["running", "succeeded", "failed"],
    }).notNull(),
    failure: jsonb("failure").$type<InferenceFailure>(),
    resultDigest: text("result_digest"),
  },
  (t) => [
    primaryKey({ columns: [t.imageId, t.modelVersionId, t.attempt] }),
    foreignKey({
      columns: [t.imageId, t.modelVersionId],
      foreignColumns: [inferenceTasks.imageId, inferenceTasks.modelVersionId],
    }).onDelete("cascade"),
    uniqueIndex("inference_attempts_one_per_worker")
      .on(t.workerId)
      .where(sql`${t.status} = 'running'`),
    uniqueIndex("inference_attempts_one_per_task")
      .on(t.imageId, t.modelVersionId)
      .where(sql`${t.status} = 'running'`),
    index("inference_attempts_worker_failure_idx")
      .on(t.workerId, t.finishedAt)
      .where(sql`${t.status} = 'failed'`),
    check(
      "inference_attempts_deadline_check",
      sql`${t.attempt} > 0 and ${t.startedAt} < ${t.deadlineAt}`,
    ),
    check(
      "inference_attempts_framing_check",
      sql`case when ${t.coverage} is null
        then ${t.framingDigest} in ('full', 'legacy')
        else ${t.framingDigest} ~ '^[0-9a-f]{64}$' end`,
    ),
    check(
      "inference_attempts_state_check",
      sql`case ${t.status}
    when 'running' then ${t.finishedAt} is null and ${t.failure} is null and ${t.resultDigest} is null
    when 'succeeded' then ${t.finishedAt} is not null and ${t.failure} is null and ${t.resultDigest} is not null
    when 'failed' then ${t.finishedAt} is not null and ${t.failure} is not null and ${t.resultDigest} is null
    else false end`,
    ),
  ],
);

export const trainingSnapshots = pgTable(
  "training_snapshots",
  {
    id: text("id").primaryKey(),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    classes: jsonb("classes").$type<string[]>().notNull(),
    area: text("area", { enum: MODEL_AREAS }).notNull(),
    createdAt: instant("created_at"),
  },
  (table) => [
    unique("training_snapshots_id_model").on(table.id, table.modelId),
    index("training_snapshots_model_idx").on(table.modelId),
    check(
      "training_snapshots_area_check",
      sql`${table.area} in ('image', 'dish')`,
    ),
  ],
);

export const trainingSnapshotImages = pgTable(
  "training_snapshot_images",
  {
    snapshotId: text("snapshot_id").notNull(),
    modelId: text("model_id").notNull(),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    split: text("split", { enum: IMAGE_SPLITS }).notNull(),
    coverage: jsonb("coverage").$type<ImageCoverage>(),
    revisionId: uuid("revision_id"),
    // Only for snapshots taken before revisions kept documents and matching none of them.
    annotation: jsonb("annotation").$type<AnnotationDocument>(),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.imageId] }),
    foreignKey({
      columns: [table.snapshotId, table.modelId],
      foreignColumns: [trainingSnapshots.id, trainingSnapshots.modelId],
    }).onDelete("cascade"),
    foreignKey({
      name: "training_snapshot_images_revision_fk",
      columns: [table.revisionId, table.imageId, table.modelId],
      foreignColumns: [
        annotationRevisions.id,
        annotationRevisions.imageId,
        annotationRevisions.modelId,
      ],
    }),
    check(
      "training_snapshot_images_source_check",
      sql`num_nonnulls(${table.revisionId}, ${table.annotation}) = 1`,
    ),
    index("training_snapshot_images_image_idx").on(table.imageId),
    check(
      "training_snapshot_images_split_check",
      sql`${table.split} in ('train', 'val')`,
    ),
    check(
      "training_snapshot_images_annotation_check",
      sql`annotation->'image'->>'digest' = ${table.imageId}`,
    ),
  ],
);

export const trainingRecords = pgTable(
  "training_records",
  {
    id: text("id").primaryKey(),
    modelId: text("model_id")
      .notNull()
      .references((): AnyPgColumn => models.id),
    createdAt: instant("created_at"),
    recipe: jsonb("recipe").$type<TrainingRecipe>().notNull(),
    snapshotId: text("snapshot_id"),
    kind: text("kind", { enum: ["managed", "offline"] }).notNull(),
    trainMembershipKnown: boolean("train_membership_known").notNull(),
    externalCorpus: jsonb("external_corpus").$type<ExternalCorpus>(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("training_records_id_model").on(t.id, t.modelId),
    unique("training_records_id_model_kind").on(t.id, t.modelId, t.kind),
    unique("training_records_id_kind").on(t.id, t.kind),
    foreignKey({
      name: "training_records_snapshot_fk",
      columns: [t.snapshotId, t.modelId],
      foreignColumns: [trainingSnapshots.id, trainingSnapshots.modelId],
    }),
    check(
      "training_records_kind_check",
      sql`case ${t.kind} when 'managed' then ${t.snapshotId} is not null and ${t.externalCorpus} is null and ${t.trainMembershipKnown} when 'offline' then ${t.externalCorpus} is not null else false end`,
    ),
    index("training_records_model_idx").on(t.modelId, t.createdAt),
  ],
);

export const trainingRecordTrainImages = pgTable(
  "training_record_train_images",
  {
    recordId: text("record_id").notNull(),
    modelId: text("model_id").notNull(),
    imageId: text("image_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.recordId, t.imageId] }),
    foreignKey({
      name: "training_record_train_images_record_fk",
      columns: [t.recordId, t.modelId],
      foreignColumns: [trainingRecords.id, trainingRecords.modelId],
    }).onDelete("cascade"),
    index("training_record_train_images_model_image_idx").on(
      t.modelId,
      t.imageId,
    ),
    index("training_record_train_images_image_idx").on(t.imageId),
    check("training_record_train_images_image_id_check", isDigest(t.imageId)),
  ],
);

export const trainingJobs = pgTable(
  "training_jobs",
  {
    id: text("id").primaryKey(),
    modelId: text("model_id").notNull(),
    recordKind: text("record_kind").generatedAlwaysAs(sql`'managed'`),
    presetId: text("preset_id").$type<TrainingPresetId>(),
    // Distinct tag selections can produce identical content-addressed snapshots.
    scopeLabel: text("scope_label").notNull().default(""),
    attempt: integer("attempt").notNull(),
    targetWorkerId: text("target_worker_id"),
    // User who started or last resumed the run; personal workers only accept runs from their owner.
    senderId: text("sender_id").references(() => users.id, {
      onDelete: "set null",
    }),
    lastProgressAt: timestamp("last_progress_at", {
      withTimezone: true,
      mode: "date",
    }),
    checkpoint: jsonb("checkpoint").$type<TrainingCheckpoint>(),
    status: text("status", { enum: TRAINING_RUN_STATUSES }).notNull(),
    workerId: text("worker_id"),
    sessionId: text("session_id"),
    phase: text("phase", { enum: TRAINING_PHASES }),
    progress: real("progress"),
    error: text("error"),
    modelVersionId: text("model_version_id"),
  },
  (table) => [
    index("training_jobs_worker_idx").on(table.workerId),
    foreignKey({
      name: "training_jobs_record_fk",
      columns: [table.id, table.modelId, table.recordKind],
      foreignColumns: [
        trainingRecords.id,
        trainingRecords.modelId,
        trainingRecords.kind,
      ],
    }),
    foreignKey({
      name: "training_jobs_published_version_fk",
      columns: [table.modelVersionId, table.id, table.attempt],
      foreignColumns: [
        modelVersions.id,
        modelVersions.trainingRecordId,
        modelVersions.trainingAttempt,
      ],
    }),
    check("training_jobs_attempt_check", sql`${table.attempt} >= 0`),
    check(
      "training_jobs_state_check",
      sql`case ${table.status}
        when 'queued' then ${table.workerId} is null and ${table.sessionId} is null and ${table.phase} is null and ${table.progress} is null and ${table.error} is null and ${table.modelVersionId} is null
        when 'paused' then ${table.workerId} is null and ${table.sessionId} is null and ${table.phase} is null and ${table.progress} is null and ${table.error} is null and ${table.modelVersionId} is null
        when 'cancelled' then ${table.workerId} is null and ${table.sessionId} is null and ${table.phase} is null and ${table.progress} is null and ${table.error} is null and ${table.modelVersionId} is null
        when 'running' then ${table.workerId} is not null and ${table.sessionId} is not null and ${table.phase} in ('preparing', 'training', 'validating') and ${table.progress} is not null and ${table.progress} between 0 and 1 and ${table.error} is null and ${table.modelVersionId} is null
        when 'succeeded' then ${table.workerId} is null and ${table.sessionId} is null and ${table.phase} is null and ${table.progress} is null and ${table.error} is null and ${table.modelVersionId} is not null
        when 'failed' then ${table.workerId} is null and ${table.sessionId} is null and ${table.phase} is null and ${table.progress} is null and length(${table.error}) between 1 and 2000 and ${table.modelVersionId} is null
        else false
      end`,
    ),
    uniqueIndex("training_jobs_one_active_per_model")
      .on(table.modelId)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);

export const trainingAttempts = pgTable(
  "training_attempts",
  {
    runId: text("run_id")
      .notNull()
      .references(() => trainingJobs.id),
    attempt: integer("attempt").notNull(),
    workerId: text("worker_id"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    outcome: text("outcome", {
      enum: TRAINING_ATTEMPT_OUTCOMES,
    }),
    error: text("error"),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.attempt] }),
    uniqueIndex("training_attempts_active_idx")
      .on(table.runId)
      .where(sql`${table.finishedAt} is null and ${table.outcome} is null`),
    check("training_attempts_number_check", sql`${table.attempt} >= 1`),
    check(
      "training_attempts_outcome_check",
      sql`
      (${table.outcome} is not distinct from 'unrecorded' and ${table.workerId} is null and ${table.startedAt} is null and ${table.finishedAt} is null and ${table.error} is null)
      or (${table.workerId} is not null and ${table.startedAt} is not null and ((${table.finishedAt} is null and ${table.outcome} is null and ${table.error} is null)
      or (${table.finishedAt} is not null and ${table.outcome} is not null and
        case ${table.outcome}
          when 'failed' then ${table.error} is not null and length(${table.error}) between 1 and 2000
          when 'succeeded' then ${table.error} is null
          when 'paused' then ${table.error} is null
          when 'cancelled' then ${table.error} is null
          when 'expired' then ${table.error} is null
          else false
        end)))
    `,
    ),
  ],
);

export const trainingEpochs = pgTable(
  "training_epochs",
  {
    runId: text("run_id")
      .notNull()
      .references(() => trainingRecords.id),
    attempt: integer("attempt"),
    recordKind: text("record_kind").generatedAlwaysAs(
      sql`case when attempt is null then 'offline' else 'managed' end`,
    ),
    epoch: integer("epoch").notNull(),
    recordedAt: instant("recorded_at"),
    trainBoxLoss: doublePrecision("train_box_loss"),
    trainClassificationLoss: doublePrecision("train_classification_loss"),
    trainRegressionLoss: doublePrecision("train_regression_loss"),
    valBoxLoss: doublePrecision("val_box_loss"),
    valClassificationLoss: doublePrecision("val_classification_loss"),
    valRegressionLoss: doublePrecision("val_regression_loss"),
    precision: doublePrecision("precision"),
    recall: doublePrecision("recall"),
    map50: doublePrecision("map50"),
    map50To95: doublePrecision("map50_95"),
    fitness: doublePrecision("fitness"),
    learningRate: doublePrecision("learning_rate"),
  },
  (table) => [
    foreignKey({
      name: "training_epochs_attempt_fk",
      columns: [table.runId, table.attempt],
      foreignColumns: [trainingAttempts.runId, trainingAttempts.attempt],
    }),
    foreignKey({
      name: "training_epochs_record_kind_fk",
      columns: [table.runId, table.recordKind],
      foreignColumns: [trainingRecords.id, trainingRecords.kind],
    }),
    unique("training_epochs_stream_epoch")
      .on(table.runId, table.attempt, table.epoch)
      .nullsNotDistinct(),
    check(
      "training_epochs_measured_check",
      sql`num_nonnulls(
      ${table.trainBoxLoss}, ${table.trainClassificationLoss}, ${table.trainRegressionLoss},
      ${table.valBoxLoss}, ${table.valClassificationLoss}, ${table.valRegressionLoss},
      ${table.precision}, ${table.recall}, ${table.map50}, ${table.map50To95}, ${table.fitness}, ${table.learningRate}
    ) > 0`,
    ),
    check(
      "training_epochs_order_check",
      sql`${table.attempt} >= 1 and ${table.epoch} >= 1`,
    ),
  ],
);

export const annotationRuns = pgTable(
  "annotation_runs",
  {
    id: uuid("id").primaryKey(),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id),
    modelId: text("model_id")
      .notNull()
      .references(() => models.id),
    definition: jsonb("definition").$type<AnnotationDefinition>().notNull(),
    status: text("status", { enum: ANNOTATION_RUN_STATUSES }).notNull(),
    completed: integer("completed").notNull().default(0),
    total: integer("total").notNull(),
    createdAt: instant("created_at"),
    updatedAt: instant("updated_at"),
    changesetId: uuid("changeset_id").references(() => annotationChangesets.id),
  },
  (table) => [
    index("annotation_runs_image_model_idx").on(
      table.imageId,
      table.modelId,
      table.createdAt,
    ),
    uniqueIndex("annotation_runs_active_idx")
      .on(table.imageId, table.modelId)
      .where(sql`${table.status} = 'running'`),
    check(
      "annotation_runs_status_check",
      sql`${table.status} in ('running', 'succeeded', 'cancelled')`,
    ),
    check(
      "annotation_runs_progress_check",
      sql`${table.completed} >= 0 and ${table.total} > 0 and ${table.completed} <= ${table.total}`,
    ),
  ],
);

export const annotationTasks = pgTable(
  "annotation_tasks",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => annotationRuns.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    region: jsonb("region").$type<ImageRegion>().notNull(),
    response: jsonb("response").$type<RegionProposal>(),
    acceptedProposalId: text("accepted_proposal_id"),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.taskId] }),
    unique("annotation_tasks_identifier_unique").on(table.taskId),
    check(
      "annotation_tasks_acceptance_check",
      sql`(${table.response} is null) = (${table.acceptedProposalId} is null)`,
    ),
  ],
);

export const annotationPreviews = pgTable(
  "annotation_previews",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => annotationRuns.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    proposalId: text("proposal_id").notNull(),
    response: jsonb("response").$type<RegionProposal>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.taskId, table.proposalId] }),
    foreignKey({
      columns: [table.runId, table.taskId],
      foreignColumns: [annotationTasks.runId, annotationTasks.taskId],
    }).onDelete("cascade"),
  ],
);
