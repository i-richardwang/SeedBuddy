ALTER TABLE "annotation_changeset_images" DROP CONSTRAINT "changeset_image_scan_status";--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "dish_override" jsonb;--> statement-breakpoint
ALTER TABLE "model_versions" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
UPDATE "model_versions" SET "retired_at" = "created_at" WHERE "artifact" IS NULL;--> statement-breakpoint
CREATE INDEX "changesets_model_frozen_created_idx" ON "annotation_changesets" USING btree ("model_id","frozen","created_at");--> statement-breakpoint
CREATE INDEX "annotation_revisions_model_idx" ON "annotation_revisions" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "annotation_revisions_changeset_idx" ON "annotation_revisions" USING btree ("changeset_id");--> statement-breakpoint
CREATE INDEX "annotations_model_idx" ON "annotations" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "changeset_images_image_idx" ON "annotation_changeset_images" USING btree ("image_id");--> statement-breakpoint
CREATE INDEX "changeset_ops_changeset_idx" ON "annotation_changeset_ops" USING btree ("changeset_id");--> statement-breakpoint
CREATE INDEX "changeset_ops_revision_idx" ON "annotation_changeset_ops" USING btree ("applied_revision_id");--> statement-breakpoint
CREATE INDEX "model_uploads_expiry_idx" ON "model_uploads" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "model_versions_weights_idx" ON "model_versions" USING btree ("weights_key");--> statement-breakpoint
CREATE INDEX "training_jobs_worker_idx" ON "training_jobs" USING btree ("worker_id");--> statement-breakpoint
ALTER TABLE "annotation_changeset_images" ADD CONSTRAINT "changeset_image_scan_status" CHECK ("annotation_changeset_images"."scan_status" in ('pending','confirmed','rejected','superseded','reverted'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION require_current_runnable_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM model_versions WHERE id = NEW.current_version_id AND (artifact IS NULL OR retired_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'A retired model version cannot be current' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION require_retirable_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_id text;
BEGIN
  SELECT current_version_id INTO current_id FROM models WHERE id = NEW.model_id FOR NO KEY UPDATE;
  IF current_id = NEW.id THEN
    RAISE EXCEPTION 'The current model version cannot be retired' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER model_versions_retirable BEFORE UPDATE OF retired_at ON model_versions
FOR EACH ROW WHEN (NEW.retired_at IS NOT NULL) EXECUTE FUNCTION require_retirable_version();
