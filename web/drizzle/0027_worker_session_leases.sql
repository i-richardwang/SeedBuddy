ALTER TABLE "inference_attempts" DROP CONSTRAINT "inference_attempts_deadline_check";
--> statement-breakpoint
ALTER TABLE "training_jobs" DROP CONSTRAINT "training_jobs_state_check";
--> statement-breakpoint
DROP INDEX "inference_attempts_expiry_idx";
--> statement-breakpoint
-- A worker's session carries the one lease and names the one piece of work it holds. Tasks and
-- runs keep only their own clocks (`deadline_at`, `last_progress_at`).
ALTER TABLE "worker_sessions" ADD COLUMN "lease_expires_at" timestamp with time zone;
--> statement-breakpoint
UPDATE worker_sessions SET lease_expires_at = last_seen_at + interval '180 seconds';
--> statement-breakpoint
ALTER TABLE "worker_sessions" ALTER COLUMN "lease_expires_at" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "worker_sessions" ADD COLUMN "slot" jsonb;
--> statement-breakpoint
-- Work whose own lease still ran keeps its worker. Everything else is reclaimed as before.
UPDATE worker_sessions s
SET slot = jsonb_build_object('kind', 'inference', 'versionId', a.model_version_id, 'digest', a.image_id, 'attempt', a.attempt)
FROM inference_attempts a
WHERE a.status = 'running' AND a.lease_expires_at > now()
  AND a.worker_id = s.worker_id AND a.session_id = s.session_id;
--> statement-breakpoint
UPDATE worker_sessions s
SET slot = jsonb_build_object('kind', 'training', 'runId', j.id, 'attempt', j.attempt)
FROM training_jobs j
WHERE j.status = 'running' AND j.lease_expires_at > now()
  AND j.worker_id = s.worker_id AND j.session_id = s.session_id;
--> statement-breakpoint
ALTER TABLE "inference_attempts" DROP COLUMN "lease_expires_at";
--> statement-breakpoint
ALTER TABLE "training_jobs" DROP COLUMN "lease_expires_at";
--> statement-breakpoint
ALTER TABLE "inference_attempts" ADD CONSTRAINT "inference_attempts_deadline_check" CHECK ("inference_attempts"."attempt" > 0 and "inference_attempts"."started_at" < "inference_attempts"."deadline_at");
--> statement-breakpoint
ALTER TABLE "training_jobs" ADD CONSTRAINT "training_jobs_state_check" CHECK (case "training_jobs"."status"
        when 'queued' then "training_jobs"."worker_id" is null and "training_jobs"."session_id" is null and "training_jobs"."phase" is null and "training_jobs"."progress" is null and "training_jobs"."error" is null and "training_jobs"."model_version_id" is null
        when 'paused' then "training_jobs"."worker_id" is null and "training_jobs"."session_id" is null and "training_jobs"."phase" is null and "training_jobs"."progress" is null and "training_jobs"."error" is null and "training_jobs"."model_version_id" is null
        when 'cancelled' then "training_jobs"."worker_id" is null and "training_jobs"."session_id" is null and "training_jobs"."phase" is null and "training_jobs"."progress" is null and "training_jobs"."error" is null and "training_jobs"."model_version_id" is null
        when 'running' then "training_jobs"."worker_id" is not null and "training_jobs"."session_id" is not null and "training_jobs"."phase" in ('preparing', 'training', 'validating') and "training_jobs"."progress" is not null and "training_jobs"."progress" between 0 and 1 and "training_jobs"."error" is null and "training_jobs"."model_version_id" is null
        when 'succeeded' then "training_jobs"."worker_id" is null and "training_jobs"."session_id" is null and "training_jobs"."phase" is null and "training_jobs"."progress" is null and "training_jobs"."error" is null and "training_jobs"."model_version_id" is not null
        when 'failed' then "training_jobs"."worker_id" is null and "training_jobs"."session_id" is null and "training_jobs"."phase" is null and "training_jobs"."progress" is null and length("training_jobs"."error") between 1 and 2000 and "training_jobs"."model_version_id" is null
        else false
      end);
--> statement-breakpoint
ALTER TABLE "worker_sessions" ADD CONSTRAINT "worker_sessions_slot_check" CHECK ("worker_sessions"."slot" is null or coalesce(jsonb_typeof(slot->'attempt') = 'number' and case slot->>'kind'
        when 'inference' then jsonb_typeof(slot->'versionId') = 'string' and slot->>'digest' ~ '^[0-9a-f]{64}$'
        when 'training' then jsonb_typeof(slot->'runId') = 'string'
        else false
      end, false));