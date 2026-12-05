import { createMiddleware } from "@tanstack/react-start";
import type { ZodType } from "zod";

import { failureCategory } from "../../../domain/errors";
import { artifactUploadSchema } from "../../../domain/training/artifact";
import {
  WORKER_ATTEMPT_HEADER,
  WORKER_PROTOCOL,
  WORKER_PROTOCOL_HEADER,
  WORKER_SESSION_HEADER,
} from "../../../domain/workers/protocol";
import {
  type AttemptOwner,
  attemptClaimSchema,
  workerSessionSchema,
} from "../../../domain/workers/schema";
import { bearerToken } from "../../auth/public";
import { authenticateWorker } from "../../workers/public";
import { httpFailure } from "./failure";

export class WorkerRequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 422 = 400,
  ) {
    super(message);
  }
}

function refuseOtherProtocol(request: Request): Response | null {
  const stated = request.headers.get(WORKER_PROTOCOL_HEADER);
  if (stated === String(WORKER_PROTOCOL)) return null;
  return httpFailure(
    `This workbench speaks worker protocol ${WORKER_PROTOCOL}, not ${stated ?? "none"}; install the worker package it ships`,
    426,
    { Upgrade: `seedbuddy-worker/${WORKER_PROTOCOL}` },
  );
}

export const requireEnrolledWorker = createMiddleware().server(
  async ({ request, next }) => {
    const refusal = refuseOtherProtocol(request);
    if (refusal) return refusal;
    try {
      const token = bearerToken(request);
      const worker = token ? await authenticateWorker(token) : null;
      if (!worker) return httpFailure("Unknown worker token", 401);
      if (worker.suspended)
        return httpFailure(
          "The account this worker belongs to is suspended; start the worker again once the account is reinstated",
          403,
        );
      return await next({ context: { workerId: worker.workerId } });
    } catch (error) {
      return workerErrorResponse(error, "Worker request failed");
    }
  },
);

export async function parseWorkerJson<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<T> {
  let value: unknown;
  try {
    value = await request.json();
  } catch {
    throw new WorkerRequestError("Request body must be valid JSON");
  }
  return parseWorkerValue(value, schema, "Request body");
}

export function parseWorkerSession(request: Request, workerId: string) {
  return {
    workerId,
    ...parseWorkerValue(
      { sessionId: request.headers.get(WORKER_SESSION_HEADER) },
      workerSessionSchema,
      "Worker session",
    ),
  };
}

export function parseWorkerValue<T>(
  value: unknown,
  schema: ZodType<T>,
  name: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new WorkerRequestError(`${name} is invalid`);
  return parsed.data;
}

function statusOf(error: unknown): number | null {
  if (error instanceof WorkerRequestError) return error.status;
  const category = failureCategory(error);
  if (category !== null)
    return {
      not_found: 404,
      conflict: 409,
      invalid_request: 422,
      forbidden: 403,
    }[category];
  return null;
}

export function workerErrorResponse(
  error: unknown,
  operation: string,
): Response {
  const message = error instanceof Error ? error.message : String(error);
  const status = statusOf(error);
  if (status !== null) return httpFailure(message, status);
  console.error(`${operation}: ${message}`);
  return httpFailure(operation, 500);
}

export function parseAttemptOwner(
  request: Request,
  workerId: string,
): AttemptOwner {
  return {
    workerId,
    ...parseWorkerValue(
      {
        sessionId: request.headers.get(WORKER_SESSION_HEADER),
        attempt: Number(request.headers.get(WORKER_ATTEMPT_HEADER)),
      },
      attemptClaimSchema,
      "Attempt owner",
    ),
  };
}

export function parseArtifactQuery(request: Request) {
  const query = new URL(request.url).searchParams;
  return parseWorkerValue(
    {
      bytes: Number(query.get("bytes")),
      digest: query.get("digest"),
    },
    artifactUploadSchema,
    "Artifact",
  );
}
