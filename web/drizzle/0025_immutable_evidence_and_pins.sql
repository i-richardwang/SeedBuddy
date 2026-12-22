-- 1. Name the framing each image offers, and the framing each detection read.
-- These helpers reproduce `framingDigest` in src/domain/images/coverage.ts: the SHA-256 of
-- the coverage as canonical JSON (keys sorted, numbers as JavaScript prints them).
CREATE FUNCTION pg_temp.js_number(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE
    WHEN n = 0 THEN '0'
    WHEN n < 0.000001 THEN
      left(digits, 1) || CASE WHEN length(digits) > 1 THEN '.' || substr(digits, 2) ELSE '' END
      || 'e-' || (length(fraction) - length(digits) + 1)
    ELSE n::text
  END
  FROM (SELECT trim_scale((value #>> '{}')::numeric) AS n) AS number,
    LATERAL (SELECT split_part(n::text, '.', 2) AS fraction) AS part,
    LATERAL (SELECT ltrim(fraction, '0') AS digits) AS significant
$$;
--> statement-breakpoint
CREATE FUNCTION pg_temp.dish_coverage(circle jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT '{"circle":{"radius":' || pg_temp.js_number(circle->'radius')
    || ',"x":' || pg_temp.js_number(circle->'x')
    || ',"y":' || pg_temp.js_number(circle->'y')
    || '},"kind":"dish","margin":0.15}'
$$;
--> statement-breakpoint
-- `resolveDishCoverage` and `dishCoverage` as of this migration, in the same double arithmetic.
-- An override is taken as it is. An analysis counts only under the current recipe and with a
-- circle of plausible size; anything else reads the whole image. `images_analysis_check` already
-- holds the circle's numbers and its center.
CREATE FUNCTION pg_temp.image_circle(override jsonb, analysis jsonb, width integer, height integer) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(override) = 'object' THEN CASE WHEN override->>'kind' = 'dish' THEN override->'circle' END
    WHEN analysis->>'recipe' IS DISTINCT FROM 'e1f614dbf29c61d8d11e925cb9c205a0954f90dcb547337aa49e05175268e783' THEN NULL
    WHEN circle - ARRAY['x', 'y', 'radius'] = '{}'
      AND (circle->>'radius')::float8 >= (floor(short * 0.32::float8) - 1) / scale
      AND (circle->>'radius')::float8 <= (floor(short * 0.49::float8) + 1) / scale THEN circle
  END
  FROM (SELECT nullif(analysis->'circle', 'null') AS circle,
      least(1::float8, 1200::float8 / greatest(width, height)) AS scale) AS frame,
    LATERAL (SELECT greatest(1, floor(least(width, height) * scale + 0.5::float8)) AS short) AS thumbnail
$$;
--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "dish_framing_digest" text;
--> statement-breakpoint
UPDATE images SET dish_framing_digest = coalesce(
  encode(sha256(convert_to(pg_temp.dish_coverage(pg_temp.image_circle(dish_override, dish_analysis, width, height)), 'UTF8')), 'hex'),
  'full'
)
WHERE dish_override IS NOT NULL OR dish_analysis IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_dish_framing_check" CHECK (("images"."dish_framing_digest" is null) = ("images"."dish_override" is null and "images"."dish_analysis" is null)
      and ("images"."dish_framing_digest" = 'full' or "images"."dish_framing_digest" ~ '^[0-9a-f]{64}$'));
--> statement-breakpoint
ALTER TABLE "inference_outcomes" ADD COLUMN "framing_digest" text;
--> statement-breakpoint
-- A dish detection keeps the current key only when the record proves it read this framing.
-- 'legacy' matches no framing, so demand reads the image again. That holds for retired versions
-- too, since a version can be restored. Archived experiments pin their detections below,
-- whatever key they get here.
UPDATE inference_outcomes o SET framing_digest = CASE
  WHEN v.artifact->'inference'->>'area' IS DISTINCT FROM 'dish' THEN 'full'
  -- An override carries no time, and setting one used to leave the detections of versions then
  -- retired or pinned by an archived experiment in place. Either may have been undone since.
  WHEN i.dish_override IS NOT NULL THEN 'legacy'
  -- Nothing analyzed yet, or analyzed by an earlier recipe and due again.
  WHEN i.dish_analysis->>'recipe' IS DISTINCT FROM 'e1f614dbf29c61d8d11e925cb9c205a0954f90dcb547337aa49e05175268e783' THEN 'legacy'
  WHEN i.dish_analysis_attempted_at >= o.recorded_at THEN 'legacy'
  -- The analysis replaced the framing while the detection was running.
  WHEN EXISTS (
    SELECT 1 FROM inference_attempts a
    WHERE a.image_id = o.image_id AND a.model_version_id = o.model_version_id
      AND a.finished_at = o.recorded_at AND a.started_at <= i.dish_analysis_attempted_at
  ) THEN 'legacy'
  ELSE i.dish_framing_digest
END
FROM images i, model_versions v
WHERE i.id = o.image_id AND v.id = o.model_version_id;
--> statement-breakpoint
ALTER TABLE "inference_outcomes" ALTER COLUMN "framing_digest" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "inference_outcomes" ADD CONSTRAINT "inference_outcomes_framing_check" CHECK ("inference_outcomes"."framing_digest" in ('full', 'legacy') or "inference_outcomes"."framing_digest" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE "inference_attempts" ADD COLUMN "coverage" jsonb;
--> statement-breakpoint
ALTER TABLE "inference_attempts" ADD COLUMN "framing_digest" text;
--> statement-breakpoint
-- No attempt recorded the dish framing it was given, so a dish attempt never claims one: 'legacy'
-- here is the baseline for history, not a framing. The result of an attempt still running is
-- dropped and its image queued again, and a failed task starts over under a known framing.
UPDATE inference_attempts a SET framing_digest = CASE
  WHEN v.artifact->'inference'->>'area' IS DISTINCT FROM 'dish' THEN 'full' ELSE 'legacy'
END
FROM model_versions v
WHERE v.id = a.model_version_id;
--> statement-breakpoint
ALTER TABLE "inference_attempts" ALTER COLUMN "framing_digest" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "inference_attempts" ADD CONSTRAINT "inference_attempts_framing_check" CHECK (case when "inference_attempts"."coverage" is null
        then "inference_attempts"."framing_digest" in ('full', 'legacy')
        else "inference_attempts"."framing_digest" ~ '^[0-9a-f]{64}$' end);
--> statement-breakpoint
DROP FUNCTION pg_temp.image_circle(jsonb, jsonb, integer, integer);
--> statement-breakpoint
DROP FUNCTION pg_temp.dish_coverage(jsonb);
--> statement-breakpoint
DROP FUNCTION pg_temp.js_number(jsonb);
--> statement-breakpoint
-- An infinite availability marked an invalidated target. Demand now requeues whatever has no
-- fresh detection, so these become ordinary finished tasks that keep their attempt counter.
UPDATE inference_tasks SET status = 'succeeded', available_at = now(), finished_at = now(), error = NULL
WHERE NOT isfinite(available_at);
--> statement-breakpoint
-- 2. Give every annotation revision its whole document, and leave the head only a pointer.
ALTER TABLE "annotation_revisions" ADD COLUMN "document" jsonb;
--> statement-breakpoint
ALTER TABLE "annotation_revisions" DISABLE TRIGGER "immutable_annotation_revision";
--> statement-breakpoint
-- Replay each chain in order. A changed box keeps its place, a new one goes last. A head
-- takes the document it already had.
DO $$
DECLARE
  revision record;
  subject text[];
  boxes jsonb;
BEGIN
  FOR revision IN
    SELECT r.id, ARRAY[r.image_id, r.model_id] AS subject, i.width, i.height,
      coalesce(r.delta->'before', '[]') AS before, coalesce(r.delta->'after', '[]') AS after,
      h.document AS head
    FROM annotation_revisions r
    JOIN images i ON i.id = r.image_id
    LEFT JOIN annotations h ON h.revision_id = r.id
    ORDER BY r.image_id, r.model_id, r.sequence
  LOOP
    IF revision.subject IS DISTINCT FROM subject THEN
      subject := revision.subject;
      boxes := '[]';
    END IF;
    IF revision.head IS NOT NULL THEN
      boxes := revision.head->'instances';
    ELSE
      SELECT coalesce(jsonb_agg(next.box ORDER BY next.added, next.position), '[]') INTO boxes
      FROM (
        SELECT false AS added, kept.position, coalesce(changed.box, kept.box) AS box
        FROM jsonb_array_elements(boxes) WITH ORDINALITY AS kept(box, position)
        LEFT JOIN jsonb_array_elements(revision.after) AS changed(box)
          ON changed.box->>'id' = kept.box->>'id'
        WHERE changed.box IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(revision.before) AS gone(box)
          WHERE gone.box->>'id' = kept.box->>'id'
        )
        UNION ALL
        SELECT true, new.position, new.box
        FROM jsonb_array_elements(revision.after) WITH ORDINALITY AS new(box, position)
        WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(boxes) AS kept(box)
          WHERE kept.box->>'id' = new.box->>'id'
        )
      ) AS next;
    END IF;
    UPDATE annotation_revisions SET document = coalesce(revision.head, jsonb_build_object(
      'schemaVersion', 1,
      'image', jsonb_build_object('digest', revision.subject[1], 'width', revision.width, 'height', revision.height),
      'instances', boxes
    ))
    WHERE id = revision.id;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "annotation_revisions" ENABLE TRIGGER "immutable_annotation_revision";
--> statement-breakpoint
ALTER TABLE "annotation_revisions" ALTER COLUMN "document" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "annotation_revisions" ADD COLUMN "tally" jsonb GENERATED ALWAYS AS (document_tally(document)) STORED NOT NULL;
--> statement-breakpoint
ALTER TABLE "annotation_revisions" ADD CONSTRAINT "revision_document_image" CHECK (document->'image'->>'digest' = "annotation_revisions"."image_id");
--> statement-breakpoint
ALTER TABLE "annotations" DROP CONSTRAINT "annotations_image_check";
--> statement-breakpoint
ALTER TABLE "annotations" DROP COLUMN "tally";
--> statement-breakpoint
ALTER TABLE "annotations" DROP COLUMN "document";
--> statement-breakpoint
ALTER TABLE "annotations" DROP COLUMN "complete";
--> statement-breakpoint
ALTER TABLE "annotations" DROP COLUMN "updated_at";
--> statement-breakpoint
CREATE VIEW "public"."annotation_heads" AS (select "annotations"."image_id", "annotations"."model_id", "annotations"."revision_id", "annotation_revisions"."complete", "annotation_revisions"."document", "annotation_revisions"."tally" from "annotations" inner join "annotation_revisions" on "annotation_revisions"."id" = "annotations"."revision_id");
--> statement-breakpoint
-- 3. Training snapshots point at the revision they took. A document that equals no revision
-- from before the snapshot stays embedded.
ALTER TABLE "training_snapshot_images" ADD COLUMN "revision_id" uuid;
--> statement-breakpoint
ALTER TABLE "training_snapshot_images" ALTER COLUMN "annotation" DROP NOT NULL;
--> statement-breakpoint
UPDATE training_snapshot_images t SET revision_id = matched.revision_id, annotation = NULL
FROM (
  SELECT DISTINCT ON (s.snapshot_id, s.image_id) s.snapshot_id, s.image_id, r.id AS revision_id
  FROM training_snapshot_images s
  JOIN training_snapshots parent ON parent.id = s.snapshot_id
  JOIN annotation_revisions r
    ON r.image_id = s.image_id AND r.model_id = s.model_id AND r.document = s.annotation
    AND r.created_at <= parent.created_at
  ORDER BY s.snapshot_id, s.image_id, r.complete DESC, r.sequence DESC
) AS matched
WHERE matched.snapshot_id = t.snapshot_id AND matched.image_id = t.image_id;
--> statement-breakpoint
ALTER TABLE "training_snapshot_images" ADD CONSTRAINT "training_snapshot_images_source_check" CHECK (num_nonnulls("training_snapshot_images"."revision_id", "training_snapshot_images"."annotation") = 1);
--> statement-breakpoint
ALTER TABLE "training_snapshot_images" ADD CONSTRAINT "training_snapshot_images_revision_fk" FOREIGN KEY ("revision_id","image_id","model_id") REFERENCES "public"."annotation_revisions"("id","image_id","model_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- 4. An archived experiment pins the evidence each photograph had.
ALTER TABLE "experiments" ADD COLUMN "archived" boolean GENERATED ALWAYS AS (archived_at is not null) STORED NOT NULL;
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_id_model_archived" UNIQUE("id","model_id","archived");
--> statement-breakpoint
CREATE TABLE "experiment_archived_image_pins" (
	"experiment_id" uuid NOT NULL,
	"observation_image_id" uuid NOT NULL,
	"archived" boolean DEFAULT true NOT NULL,
	"model_id" text NOT NULL,
	"image_id" text NOT NULL,
	"revision_id" uuid,
	"detection" jsonb,
	"detection_tally" jsonb GENERATED ALWAYS AS (document_tally(detection)) STORED,
	"unclear" boolean NOT NULL,
	CONSTRAINT "experiment_archived_image_pins_experiment_id_observation_image_id_pk" PRIMARY KEY("experiment_id","observation_image_id"),
	CONSTRAINT "archived_pins_archived_check" CHECK ("experiment_archived_image_pins"."archived"),
	CONSTRAINT "archived_pins_detection_check" CHECK ("experiment_archived_image_pins"."detection" is null or detection->'image'->>'digest' = "experiment_archived_image_pins"."image_id")
);
--> statement-breakpoint
ALTER TABLE "experiment_archived_image_pins" ADD CONSTRAINT "archived_pins_observation_image_fk" FOREIGN KEY ("experiment_id","observation_image_id") REFERENCES "public"."experiment_observation_images"("experiment_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_archived_image_pins" ADD CONSTRAINT "archived_pins_experiment_fk" FOREIGN KEY ("experiment_id","model_id","archived") REFERENCES "public"."experiments"("id","model_id","archived") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_archived_image_pins" ADD CONSTRAINT "archived_pins_revision_fk" FOREIGN KEY ("revision_id","image_id","model_id") REFERENCES "public"."annotation_revisions"("id","image_id","model_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Pin what an archived experiment has been showing: the detection of its pinned version,
-- whatever framing it read.
INSERT INTO experiment_archived_image_pins (experiment_id, observation_image_id, model_id, image_id, revision_id, detection, unclear)
SELECT p.experiment_id, p.id, e.model_id, p.image_id, h.revision_id, o.document, i.unclear
FROM experiment_observation_images p
JOIN experiments e ON e.id = p.experiment_id
JOIN images i ON i.id = p.image_id
LEFT JOIN annotation_heads h ON h.image_id = p.image_id AND h.model_id = e.model_id AND h.complete
LEFT JOIN inference_outcomes o ON o.image_id = p.image_id AND o.model_version_id = e.pinned_version_id
WHERE e.archived_at IS NOT NULL;
--> statement-breakpoint
-- 5. Who recorded a reading or a culture event. Rows from before stay unattributed.
ALTER TABLE "experiment_culture_events" ADD COLUMN "recorded_by" text;
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" ADD COLUMN "recorded_by" text;
--> statement-breakpoint
ALTER TABLE "experiment_culture_events" ADD CONSTRAINT "experiment_culture_events_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" ADD CONSTRAINT "experiment_manual_readings_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
