-- A count entered by hand was overwritten in place, so nobody could tell what it said before, or that
-- it was withdrawn. Every count and every withdrawal is now a revision of its own, and the row that
-- used to hold the count points at the one that stands.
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
	CONSTRAINT "manual_revision_tally_check" CHECK ("experiment_manual_reading_revisions"."tally" is null or jsonb_typeof("experiment_manual_reading_revisions"."tally") = 'object')
);
--> statement-breakpoint
-- Each count that stands becomes its cell's first revision, unchanged.
INSERT INTO experiment_manual_reading_revisions (id, experiment_id, unit_id, observation_id, tally, recorded_at, recorded_by)
SELECT gen_random_uuid(), experiment_id, unit_id, observation_id, tally, recorded_at, recorded_by
FROM experiment_manual_readings
ORDER BY recorded_at, experiment_id, unit_id, observation_id;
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
ALTER TABLE "experiment_manual_reading_revisions" ADD CONSTRAINT "manual_revision_unit_fk" FOREIGN KEY ("experiment_id","unit_id") REFERENCES "public"."experiment_units"("experiment_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_manual_reading_revisions" ADD CONSTRAINT "manual_revision_observation_fk" FOREIGN KEY ("experiment_id","observation_id") REFERENCES "public"."experiment_observations"("experiment_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_manual_reading_revisions" ADD CONSTRAINT "manual_revision_author_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "manual_revision_one_root" ON "experiment_manual_reading_revisions" USING btree ("experiment_id","unit_id","observation_id") WHERE "experiment_manual_reading_revisions"."parent_revision_id" is null;
--> statement-breakpoint
CREATE INDEX "manual_revision_history" ON "experiment_manual_reading_revisions" USING btree ("experiment_id","unit_id","observation_id","sequence");
--> statement-breakpoint
CREATE INDEX "manual_revision_observation_idx" ON "experiment_manual_reading_revisions" USING btree ("experiment_id","observation_id");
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
-- Two things may still touch a revision: deleting its author's account, which forgets who recorded
-- it, and deleting its unit or observation, which nothing allows while a count stands.
CREATE FUNCTION forbid_manual_revision_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.recorded_by IS NULL AND to_jsonb(NEW) - 'recorded_by' = to_jsonb(OLD) - 'recorded_by' THEN
      RETURN NEW;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM experiment_units u WHERE u.experiment_id = OLD.experiment_id AND u.id = OLD.unit_id)
    OR NOT EXISTS (SELECT 1 FROM experiment_observations o WHERE o.experiment_id = OLD.experiment_id AND o.id = OLD.observation_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Manual reading revisions are immutable';
END $$;
--> statement-breakpoint
CREATE TRIGGER immutable_manual_revision BEFORE UPDATE OR DELETE ON experiment_manual_reading_revisions FOR EACH ROW EXECUTE FUNCTION forbid_manual_revision_edit();
--> statement-breakpoint
-- Archiving pins what an experiment reads only until it is reopened. A release keeps a result for good:
-- the numbers in its snapshot, and the photographs and annotations they came from.
CREATE TABLE "experiment_result_releases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"experiment_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"label" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text,
	"effective_version_id" text,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "experiment_result_releases_version" UNIQUE("experiment_id","version"),
	CONSTRAINT "experiment_result_releases_version_check" CHECK ("experiment_result_releases"."version" >= 1),
	CONSTRAINT "experiment_result_releases_label_check" CHECK ("experiment_result_releases"."label" = btrim("experiment_result_releases"."label") and length("experiment_result_releases"."label") between 1 and 120),
	CONSTRAINT "experiment_result_releases_note_check" CHECK ("experiment_result_releases"."note" = btrim("experiment_result_releases"."note") and length("experiment_result_releases"."note") <= 2000),
	CONSTRAINT "experiment_result_releases_snapshot_check" CHECK (coalesce("experiment_result_releases"."snapshot"->'records'->'experiment'->>'id' = "experiment_result_releases"."experiment_id"::text, false))
);
--> statement-breakpoint
CREATE TABLE "experiment_result_release_images" (
	"release_id" uuid NOT NULL,
	"image_id" text NOT NULL,
	"annotation_revision_id" uuid,
	CONSTRAINT "result_release_images_pk" PRIMARY KEY("release_id","image_id")
);
--> statement-breakpoint
ALTER TABLE "experiment_result_releases" ADD CONSTRAINT "result_release_experiment_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_releases" ADD CONSTRAINT "result_release_author_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_releases" ADD CONSTRAINT "result_release_model_version_fk" FOREIGN KEY ("effective_version_id") REFERENCES "public"."model_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_release_images" ADD CONSTRAINT "result_release_images_release_fk" FOREIGN KEY ("release_id") REFERENCES "public"."experiment_result_releases"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_release_images" ADD CONSTRAINT "result_release_images_image_fk" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "experiment_result_release_images" ADD CONSTRAINT "result_release_images_revision_fk" FOREIGN KEY ("annotation_revision_id") REFERENCES "public"."annotation_revisions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "experiment_result_release_images_image_idx" ON "experiment_result_release_images" USING btree ("image_id");
--> statement-breakpoint
-- Again, only deleting the author's account may touch a release.
CREATE FUNCTION forbid_release_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'experiment_result_releases' THEN
    IF to_jsonb(NEW) ->> 'created_by' IS NULL AND to_jsonb(NEW) - 'created_by' = to_jsonb(OLD) - 'created_by' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Result releases are immutable';
END $$;
--> statement-breakpoint
CREATE TRIGGER immutable_result_release BEFORE UPDATE OR DELETE ON experiment_result_releases FOR EACH ROW EXECUTE FUNCTION forbid_release_edit();
--> statement-breakpoint
CREATE TRIGGER immutable_result_release_image BEFORE UPDATE OR DELETE ON experiment_result_release_images FOR EACH ROW EXECUTE FUNCTION forbid_release_edit();
