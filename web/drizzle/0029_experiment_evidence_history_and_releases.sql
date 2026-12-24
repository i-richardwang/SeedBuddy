-- A count entered by hand was overwritten in place, so nobody could tell what it said before, or that
-- it was withdrawn. Every count and every withdrawal is now a revision of its own, and the row that
-- used to hold the count points at the one that stands. The history outlives the unit and the day it is
-- about, so it refers to neither.
CREATE TABLE "experiment_manual_reading_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sequence" serial NOT NULL,
	"parent_revision_id" uuid,
	"experiment_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"tally" jsonb,
	"recorded_at" timestamp with time zone NOT NULL,
	"recorded_by" text,
	CONSTRAINT "manual_revision_one_child" UNIQUE("parent_revision_id"),
	CONSTRAINT "manual_revision_subject" UNIQUE("id","experiment_id","unit_id","observation_id"),
	CONSTRAINT "manual_revision_parent_check" CHECK ("experiment_manual_reading_revisions"."parent_revision_id" is distinct from "experiment_manual_reading_revisions"."id"),
	CONSTRAINT "manual_revision_tally_check" CHECK ("experiment_manual_reading_revisions"."tally" is null or jsonb_typeof("experiment_manual_reading_revisions"."tally") = 'object')
);
--> statement-breakpoint
-- Each count that stands becomes its cell's first revision, unchanged. It carries its author's name
-- rather than a reference to the account, so deleting the account leaves the history as it is.
INSERT INTO experiment_manual_reading_revisions (id, experiment_id, unit_id, observation_id, tally, recorded_at, recorded_by)
SELECT gen_random_uuid(), h.experiment_id, h.unit_id, h.observation_id, h.tally, h.recorded_at, u.name
FROM experiment_manual_readings h
LEFT JOIN users u ON u.id = h.recorded_by
ORDER BY h.recorded_at, h.experiment_id, h.unit_id, h.observation_id;
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" ADD COLUMN "revision_id" uuid;
--> statement-breakpoint
UPDATE experiment_manual_readings h SET revision_id = r.id
FROM experiment_manual_reading_revisions r
WHERE r.experiment_id = h.experiment_id AND r.unit_id = h.unit_id AND r.observation_id = h.observation_id;
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" ALTER COLUMN "revision_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "experiment_manual_reading_revisions" ADD CONSTRAINT "manual_revision_parent_subject_fk" FOREIGN KEY ("parent_revision_id","experiment_id","unit_id","observation_id") REFERENCES "public"."experiment_manual_reading_revisions"("id","experiment_id","unit_id","observation_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_manual_reading_revisions" ADD CONSTRAINT "manual_revision_experiment_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "manual_revision_one_root" ON "experiment_manual_reading_revisions" USING btree ("experiment_id","unit_id","observation_id") WHERE "experiment_manual_reading_revisions"."parent_revision_id" is null;
--> statement-breakpoint
CREATE INDEX "manual_revision_history" ON "experiment_manual_reading_revisions" USING btree ("experiment_id","unit_id","observation_id","sequence");
--> statement-breakpoint
CREATE INDEX "manual_revision_observation_idx" ON "experiment_manual_reading_revisions" USING btree ("experiment_id","observation_id","unit_id","sequence");
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" ADD CONSTRAINT "manual_reading_revision_fk" FOREIGN KEY ("revision_id","experiment_id","unit_id","observation_id") REFERENCES "public"."experiment_manual_reading_revisions"("id","experiment_id","unit_id","observation_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" DROP CONSTRAINT "experiment_manual_readings_tally_check";
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" DROP CONSTRAINT "experiment_manual_readings_recorded_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" DROP COLUMN "tally";
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" DROP COLUMN "recorded_at";
--> statement-breakpoint
ALTER TABLE "experiment_manual_readings" DROP COLUMN "recorded_by";
--> statement-breakpoint
CREATE VIEW "public"."manual_reading_heads" AS (select "experiment_manual_readings"."experiment_id", "experiment_manual_readings"."unit_id", "experiment_manual_readings"."observation_id", "experiment_manual_readings"."revision_id", "experiment_manual_reading_revisions"."tally", "experiment_manual_reading_revisions"."recorded_at", "experiment_manual_reading_revisions"."recorded_by" from "experiment_manual_readings" inner join "experiment_manual_reading_revisions" on "experiment_manual_reading_revisions"."id" = "experiment_manual_readings"."revision_id");
--> statement-breakpoint
-- A revision is about a unit and a day that exist when it is recorded, which are held as a foreign key
-- would hold them. It follows an older one, so a history is a line with an end.
CREATE FUNCTION check_manual_revision_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM experiment_units unit
  WHERE unit.experiment_id = NEW.experiment_id AND unit.id = NEW.unit_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A manual reading revision is about a unit of its experiment';
  END IF;
  PERFORM 1 FROM experiment_observations observation
  WHERE observation.experiment_id = NEW.experiment_id AND observation.id = NEW.observation_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A manual reading revision is about an observation of its experiment';
  END IF;
  IF NEW.parent_revision_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM experiment_manual_reading_revisions parent
    WHERE parent.id = NEW.parent_revision_id AND parent.sequence < NEW.sequence
  ) THEN
    RAISE EXCEPTION 'A manual reading revision follows one that is already recorded';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ordered_manual_revision BEFORE INSERT ON experiment_manual_reading_revisions FOR EACH ROW EXECUTE FUNCTION check_manual_revision_parent();
--> statement-breakpoint
-- Nothing changes a revision, and it goes only with its whole experiment. One that has a release never
-- does, nor one where a count still stands.
CREATE FUNCTION forbid_manual_revision_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM experiments WHERE id = OLD.experiment_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Manual reading revisions are immutable';
END $$;
--> statement-breakpoint
CREATE TRIGGER immutable_manual_revision BEFORE UPDATE OR DELETE ON experiment_manual_reading_revisions FOR EACH ROW EXECUTE FUNCTION forbid_manual_revision_edit();
--> statement-breakpoint
CREATE FUNCTION forbid_manual_revision_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Manual reading revisions are immutable';
END $$;
--> statement-breakpoint
CREATE TRIGGER forbid_manual_revision_truncate BEFORE TRUNCATE ON experiment_manual_reading_revisions FOR EACH STATEMENT EXECUTE FUNCTION forbid_manual_revision_truncate();
--> statement-breakpoint
-- The count that stands is the last one its cell was given, and a withdrawn cell has none. Recording a
-- revision is all it takes to move it, since a new revision is always the last of its cell.
CREATE FUNCTION sync_manual_reading_head() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tally IS NULL THEN
    DELETE FROM experiment_manual_readings
    WHERE experiment_id = NEW.experiment_id AND unit_id = NEW.unit_id AND observation_id = NEW.observation_id;
  ELSE
    INSERT INTO experiment_manual_readings (experiment_id, unit_id, observation_id, revision_id)
    VALUES (NEW.experiment_id, NEW.unit_id, NEW.observation_id, NEW.id)
    ON CONFLICT (experiment_id, unit_id, observation_id) DO UPDATE SET revision_id = EXCLUDED.revision_id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER sync_manual_reading_head AFTER INSERT ON experiment_manual_reading_revisions FOR EACH ROW EXECUTE FUNCTION sync_manual_reading_head();
--> statement-breakpoint
-- And nothing else moves it. A statement of the trigger above runs one level deeper than any other.
CREATE FUNCTION forbid_manual_reading_head_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'Manual reading heads follow revisions';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER forbid_manual_reading_head_edit BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON experiment_manual_readings FOR EACH STATEMENT EXECUTE FUNCTION forbid_manual_reading_head_edit();
--> statement-breakpoint
-- A result worth citing has to stay as it was. A release keeps one for good: the numbers in its
-- snapshot, and for each photograph the annotation, detection and dish they came from. Archiving an
-- experiment publishes one too, and the experiment reads it until it is reopened.
CREATE TABLE "experiment_result_releases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"experiment_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text,
	"effective_version_id" text,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "experiment_result_releases_version" UNIQUE("experiment_id","version"),
	CONSTRAINT "experiment_result_releases_subject" UNIQUE("id","experiment_id"),
	CONSTRAINT "experiment_result_releases_kind_check" CHECK ("experiment_result_releases"."kind" in ('published', 'archived', 'upgraded')),
	CONSTRAINT "experiment_result_releases_version_check" CHECK ("experiment_result_releases"."version" >= 1),
	CONSTRAINT "experiment_result_releases_label_check" CHECK ("experiment_result_releases"."label" = btrim("experiment_result_releases"."label") and length("experiment_result_releases"."label") between 1 and 120),
	CONSTRAINT "experiment_result_releases_note_check" CHECK ("experiment_result_releases"."note" = btrim("experiment_result_releases"."note") and length("experiment_result_releases"."note") <= 2000),
	CONSTRAINT "experiment_result_releases_snapshot_check" CHECK (coalesce("experiment_result_releases"."snapshot"->'design'->'experiment'->>'id' = "experiment_result_releases"."experiment_id"::text, false))
);
--> statement-breakpoint
CREATE TABLE "experiment_result_release_images" (
	"release_id" uuid NOT NULL,
	"image_id" text NOT NULL,
	"annotation_revision_id" uuid,
	"detection" jsonb,
	"detection_tally" jsonb GENERATED ALWAYS AS (document_tally(detection)) STORED,
	"framing_digest" text,
	"dish" jsonb,
	"unclear" boolean NOT NULL,
	CONSTRAINT "result_release_images_pk" PRIMARY KEY("release_id","image_id"),
	CONSTRAINT "result_release_images_detection_check" CHECK ("experiment_result_release_images"."detection" is null or detection->'image'->>'digest' = "experiment_result_release_images"."image_id"),
	CONSTRAINT "result_release_images_dish_check" CHECK ("experiment_result_release_images"."dish" is null or ("experiment_result_release_images"."dish"->'x' is not null and "experiment_result_release_images"."dish"->'y' is not null and "experiment_result_release_images"."dish"->'radius' is not null))
);
--> statement-breakpoint
ALTER TABLE "experiment_result_releases" ADD CONSTRAINT "result_release_experiment_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_releases" ADD CONSTRAINT "result_release_model_version_fk" FOREIGN KEY ("effective_version_id") REFERENCES "public"."model_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Deferred, because the photographs are kept first and the snapshot is worked out from what was kept.
ALTER TABLE "experiment_result_release_images" ADD CONSTRAINT "result_release_images_release_fk" FOREIGN KEY ("release_id") REFERENCES "public"."experiment_result_releases"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "experiment_result_release_images" ADD CONSTRAINT "result_release_images_image_fk" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_release_images" ADD CONSTRAINT "result_release_images_revision_fk" FOREIGN KEY ("annotation_revision_id") REFERENCES "public"."annotation_revisions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "experiment_result_release_images_image_idx" ON "experiment_result_release_images" USING btree ("image_id");
--> statement-breakpoint
CREATE FUNCTION forbid_release_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Result releases are immutable';
END $$;
--> statement-breakpoint
CREATE TRIGGER immutable_result_release BEFORE UPDATE OR DELETE ON experiment_result_releases FOR EACH ROW EXECUTE FUNCTION forbid_release_edit();
--> statement-breakpoint
CREATE TRIGGER forbid_result_release_truncate BEFORE TRUNCATE ON experiment_result_releases FOR EACH STATEMENT EXECUTE FUNCTION forbid_release_edit();
--> statement-breakpoint
CREATE TRIGGER immutable_result_release_image BEFORE UPDATE OR DELETE ON experiment_result_release_images FOR EACH ROW EXECUTE FUNCTION forbid_release_edit();
--> statement-breakpoint
CREATE TRIGGER forbid_result_release_image_truncate BEFORE TRUNCATE ON experiment_result_release_images FOR EACH STATEMENT EXECUTE FUNCTION forbid_release_edit();
--> statement-breakpoint
-- The photographs a release rests on are kept before it is. Once it exists, it rests on no others.
CREATE FUNCTION forbid_release_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM experiment_result_releases WHERE id = NEW.release_id) THEN
    RAISE EXCEPTION 'Result release evidence is closed';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER closed_result_release_images BEFORE INSERT ON experiment_result_release_images FOR EACH ROW EXECUTE FUNCTION forbid_release_evidence();
--> statement-breakpoint
ALTER TABLE "experiments" ADD COLUMN "archived_release_id" uuid;
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_archived_release_fk" FOREIGN KEY ("archived_release_id","id") REFERENCES "public"."experiment_result_releases"("id","experiment_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_archived_release_check" CHECK ("experiments"."archived_release_id" is null or "experiments"."archived_at" is not null);
--> statement-breakpoint
-- What archived experiments pinned waits here until the application turns it into releases, before it
-- first starts (`upgradeLegacyResults`), and empties the table. Nothing else reads it.
ALTER TABLE "experiment_archived_image_pins" DROP CONSTRAINT "archived_pins_archived_check";
--> statement-breakpoint
ALTER TABLE "experiment_archived_image_pins" DROP CONSTRAINT "archived_pins_experiment_fk";
--> statement-breakpoint
ALTER TABLE "experiment_archived_image_pins" DROP COLUMN "archived";
--> statement-breakpoint
ALTER TABLE "experiment_archived_image_pins" RENAME TO "legacy_archived_image_pins";
--> statement-breakpoint
ALTER TABLE "legacy_archived_image_pins" RENAME CONSTRAINT "experiment_archived_image_pins_experiment_id_observation_image_id_pk" TO "legacy_archived_pins_pk";
--> statement-breakpoint
CREATE INDEX "legacy_archived_image_pins_image_idx" ON "legacy_archived_image_pins" USING btree ("image_id");
--> statement-breakpoint
ALTER TABLE "experiments" DROP CONSTRAINT "experiments_id_model_archived";
--> statement-breakpoint
ALTER TABLE "experiments" DROP COLUMN "archived";
