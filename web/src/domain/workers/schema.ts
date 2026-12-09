import { z } from "zod";

import { isAdmin, type WorkbenchUser } from "../auth/schema";
import { resourceIdSchema } from "../identifiers/schema";
import { runtimeDescriptorSchema } from "../inference/schema";
import { timestampSchema } from "../time";

/** Worker identity is derived from the auth token, not from the request payload. */
export const workerSessionSchema = z.strictObject({
  sessionId: resourceIdSchema,
});

export const attemptClaimSchema = workerSessionSchema.extend({
  attempt: z.int().positive(),
});
type AttemptClaim = z.infer<typeof attemptClaimSchema>;
export type AttemptOwner = WorkerIdentity & AttemptClaim;

export const workerHardwareSchema = z.strictObject({
  accelerator: z.enum(["cuda", "mps", "cpu"]),
  deviceName: z.string().trim().min(1).max(160),
  /** Accelerator VRAM (CUDA) or recommended working set / system RAM (MPS, CPU) in bytes. */
  memoryBytes: z.int().positive().nullable(),
  precision: z.enum(["bf16", "fp16", "fp32"]).nullable(),
});
export type WorkerHardware = z.infer<typeof workerHardwareSchema>;

export const workerReportSchema = workerSessionSchema.extend({
  startedAt: timestampSchema,
  runtime: runtimeDescriptorSchema,
  hardware: workerHardwareSchema,
});

export const workerSchema = workerReportSchema.extend({
  workerId: resourceIdSchema,
  hardware: workerHardwareSchema.nullable(),
  lastSeenAt: timestampSchema,
});

export const workerRefSchema = z.strictObject({ workerId: resourceIdSchema });

/** Personal workers run inference for all users but only accept training runs from their owner. */
export const workerEnrollmentRequestSchema = workerRefSchema.extend({
  personal: z.boolean(),
});

export interface WorkerOwner {
  id: string;
  name: string;
}

/** `owner` is null for shared workers. */
export interface WorkerOwnership {
  workerId: string;
  owner: WorkerOwner | null;
}

export type WorkerActivity =
  | { kind: "inference"; subject: { digest: string; filename: string | null } }
  | {
      kind: "training";
      subject: {
        runId: string;
        modelId: string;
        modelName: string;
        scopeLabel: string;
      };
    };

export interface WorkerIdentity {
  workerId: string;
  sessionId: string;
}
type WorkerReport = z.infer<typeof workerReportSchema>;
export type WorkerHeartbeat = WorkerReport & { workerId: string };
export type Worker = z.infer<typeof workerSchema>;

/** Returned once at enrollment; `token` cannot be retrieved again. */
export interface EnrolledWorker {
  workerId: string;
  token: string;
}

export function takesTrainingFrom(owner: string | null, user: string): boolean {
  return owner === null || owner === user;
}

export function removesWorker(
  user: Pick<WorkbenchUser, "id" | "role">,
  owner: string | null,
): boolean {
  return isAdmin(user) || owner === user.id;
}
