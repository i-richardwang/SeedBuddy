-- 1. Say what each proposed image is instead of inferring it from a nullable status.
ALTER TABLE "annotation_changeset_images" DROP CONSTRAINT "changeset_image_scan_status";
--> statement-breakpoint
ALTER TABLE "annotation_changeset_images" ADD COLUMN "kind" text;
--> statement-breakpoint
UPDATE annotation_changeset_images SET kind = CASE WHEN scan_status IS NULL THEN 'patch' ELSE 'scan' END;
--> statement-breakpoint
ALTER TABLE "annotation_changeset_images" ALTER COLUMN "kind" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "annotation_changeset_images" ADD CONSTRAINT "changeset_image_state_check" CHECK (case "annotation_changeset_images"."kind"
        when 'patch' then "annotation_changeset_images"."scan_status" is null and "annotation_changeset_images"."confirmed_revision_id" is null
        when 'scan' then "annotation_changeset_images"."scan_status" is not null and "annotation_changeset_images"."scan_status" in ('pending', 'confirmed', 'rejected', 'superseded', 'reverted') and ("annotation_changeset_images"."scan_status" in ('confirmed', 'reverted') or "annotation_changeset_images"."confirmed_revision_id" is null)
        else false
      end);
--> statement-breakpoint
-- 2. `conflict` describes a pending operation and is derived. A settled operation borrowed the
-- same column for the reason it ended as it did, which is a permanent fact.
ALTER TABLE "annotation_changeset_ops" DROP CONSTRAINT "changeset_op_status";
--> statement-breakpoint
ALTER TABLE "annotation_changeset_ops" ADD COLUMN "resolution_reason" text;
--> statement-breakpoint
UPDATE annotation_changeset_ops SET resolution_reason = conflict, conflict = NULL
WHERE status <> 'pending' AND conflict IS NOT NULL;
--> statement-breakpoint
-- Historical settled operations could predate `decided_by` attribution. Recover the actor
-- from the recorded revision for applied operations, and mark others as 'unknown'.
UPDATE annotation_changeset_ops o
SET decided_by = coalesce(
  CASE WHEN o.status = 'applied' THEN (
    SELECT r.actor FROM annotation_revisions r WHERE r.id = o.applied_revision_id
  ) END,
  'unknown'
)
WHERE o.status <> 'pending' AND o.decided_by IS NULL;
--> statement-breakpoint
ALTER TABLE "annotation_changeset_ops" ADD CONSTRAINT "changeset_op_state_check" CHECK (case "annotation_changeset_ops"."status"
        when 'pending' then "annotation_changeset_ops"."applied_revision_id" is null and "annotation_changeset_ops"."applied_delta" is null and "annotation_changeset_ops"."decided_by" is null and "annotation_changeset_ops"."resolution_reason" is null
        when 'applied' then "annotation_changeset_ops"."applied_revision_id" is not null and "annotation_changeset_ops"."applied_delta" is not null and "annotation_changeset_ops"."decided_by" is not null and "annotation_changeset_ops"."conflict" is null
        when 'rejected' then "annotation_changeset_ops"."applied_revision_id" is null and "annotation_changeset_ops"."applied_delta" is null and "annotation_changeset_ops"."decided_by" is not null and "annotation_changeset_ops"."conflict" is null
        when 'reverted' then "annotation_changeset_ops"."applied_revision_id" is not null and "annotation_changeset_ops"."applied_delta" is not null and "annotation_changeset_ops"."decided_by" is not null and "annotation_changeset_ops"."conflict" is null
        else false
      end);
