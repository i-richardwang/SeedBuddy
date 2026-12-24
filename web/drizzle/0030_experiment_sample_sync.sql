-- Several units can be one culture dish: a dish photographed once for two experiments is a unit of
-- each. `dish_id` says which dish a unit is, so that no two photographs of it end up on both sides of
-- a model's split. A unit starts as its own dish, and units that hold the same photograph share the
-- smallest id among them.
ALTER TABLE "experiment_units" ADD COLUMN "dish_id" uuid;
--> statement-breakpoint
UPDATE experiment_units SET dish_id = id;
--> statement-breakpoint
-- Each round hands the smallest id on to the units one photograph away, until none is left to tell.
DO $$ BEGIN
  LOOP
    UPDATE experiment_units unit SET dish_id = shown.dish_id
    FROM (
      SELECT photo.experiment_id, photo.unit_id, min(held.dish_id)::uuid AS dish_id
      FROM experiment_observation_images photo
      JOIN (
        SELECT photo.image_id, min(unit.dish_id::text COLLATE "C") AS dish_id
        FROM experiment_observation_images photo
        JOIN experiment_units unit ON unit.experiment_id = photo.experiment_id AND unit.id = photo.unit_id
        GROUP BY photo.image_id
      ) held ON held.image_id = photo.image_id
      GROUP BY photo.experiment_id, photo.unit_id
    ) shown
    WHERE unit.experiment_id = shown.experiment_id AND unit.id = shown.unit_id AND unit.dish_id > shown.dish_id;
    EXIT WHEN NOT FOUND;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "experiment_units" ALTER COLUMN "dish_id" SET NOT NULL;
--> statement-breakpoint
CREATE INDEX "experiment_units_dish_idx" ON "experiment_units" USING btree ("dish_id");
--> statement-breakpoint
-- A dish is on one side of a model's split. One with a photograph the model trains on, or has
-- trained on, belongs to training as a whole.
UPDATE model_samples sample SET split = 'train'
WHERE sample.split = 'val' AND EXISTS (
  SELECT FROM experiment_observation_images own
  JOIN experiment_units own_unit ON own_unit.experiment_id = own.experiment_id AND own_unit.id = own.unit_id
  JOIN experiment_units unit ON unit.dish_id = own_unit.dish_id
  JOIN experiment_observation_images photo ON photo.experiment_id = unit.experiment_id AND photo.unit_id = unit.id
  WHERE own.image_id = sample.image_id AND (
    EXISTS (SELECT FROM model_samples other WHERE other.model_id = sample.model_id AND other.image_id = photo.image_id AND other.split = 'train')
    OR EXISTS (SELECT FROM training_snapshot_images trained WHERE trained.model_id = sample.model_id AND trained.image_id = photo.image_id AND trained.split = 'train')
    OR EXISTS (SELECT FROM training_record_train_images trained WHERE trained.model_id = sample.model_id AND trained.image_id = photo.image_id)
  )
);
--> statement-breakpoint
-- The experiments a model draws samples from: every photograph they count, once confirmed. None does
-- yet, so nothing joins a model's samples until somebody asks for it.
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_id_model" UNIQUE("id","model_id");
--> statement-breakpoint
CREATE TABLE "model_sample_sources" (
	"model_id" text NOT NULL,
	"experiment_id" uuid NOT NULL,
	CONSTRAINT "model_sample_sources_model_id_experiment_id_pk" PRIMARY KEY("model_id","experiment_id")
);
--> statement-breakpoint
ALTER TABLE "model_sample_sources" ADD CONSTRAINT "model_sample_sources_experiment_fk" FOREIGN KEY ("experiment_id","model_id") REFERENCES "public"."experiments"("id","model_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "model_sample_sources_experiment_idx" ON "model_sample_sources" USING btree ("experiment_id");
--> statement-breakpoint
-- An experiment without observations may still change model. It leaves the old model's sources then,
-- and joins the new model's only when somebody with a say over that model adds it.
CREATE FUNCTION leave_model_sample_sources() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM model_sample_sources WHERE experiment_id = OLD.id AND model_id = OLD.model_id;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER experiments_leave_model_sources BEFORE UPDATE OF model_id ON experiments FOR EACH ROW WHEN (NEW.model_id <> OLD.model_id) EXECUTE FUNCTION leave_model_sample_sources();
--> statement-breakpoint
-- A photograph somebody took out of the samples stays out, whatever the sources hold.
CREATE TABLE "model_sample_removals" (
	"model_id" text NOT NULL,
	"image_id" text NOT NULL,
	CONSTRAINT "model_sample_removals_model_id_image_id_pk" PRIMARY KEY("model_id","image_id")
);
--> statement-breakpoint
ALTER TABLE "model_sample_removals" ADD CONSTRAINT "model_sample_removals_model_id_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "model_sample_removals" ADD CONSTRAINT "model_sample_removals_image_id_images_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "model_sample_removals_image_idx" ON "model_sample_removals" USING btree ("image_id");
