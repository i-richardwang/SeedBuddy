ALTER TABLE "training_jobs" ADD COLUMN "preset_id" text;--> statement-breakpoint
ALTER TABLE "worker_sessions" ADD COLUMN "hardware" jsonb;