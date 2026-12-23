-- An experiment can feed its model's samples: every photograph it counts, once confirmed. Off for
-- every experiment there is, so nothing joins a model's samples until somebody asks for it.
ALTER TABLE "experiments" ADD COLUMN "sync_samples" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- A photograph somebody took out of the samples stays out, however often its experiment syncs.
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
