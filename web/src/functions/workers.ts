import { createServerFn } from "@tanstack/react-start";

import { isAdmin } from "../domain/auth/schema";
import {
  workerEnrollmentRequestSchema,
  workerRefSchema,
} from "../domain/workers/schema";
import {
  workbenchStatus,
  workerPresenceDetail,
  workerPresenceStamp,
} from "../server/queries/public";
import {
  enrollWorker,
  removePersonalWorker,
  removeWorker as removeWorkerService,
  shippedWorkerPackage,
} from "../server/workers/public";
import { signedIn } from "./access";

export const getWorkers = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => workerPresenceDetail(context.user));

export const getWorkerPresence = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(({ context }) => workerPresenceStamp(context.user));

export const getWorkerPackagePath = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async () => {
    const shipped = await shippedWorkerPackage();
    return shipped ? `/worker-package/${shipped.filename}` : null;
  });

export const createWorker = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(workerEnrollmentRequestSchema)
  .handler(async ({ data, context }) => {
    if (!data.personal && !isAdmin(context.user))
      throw new Response("Forbidden", { status: 403 });
    return enrollWorker(data.workerId, data.personal ? context.user.id : null);
  });

export const removeWorker = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(workerRefSchema)
  .handler(async ({ data, context: { user } }) => {
    await (isAdmin(user)
      ? removeWorkerService(data.workerId)
      : removePersonalWorker(user.id, data.workerId));
  });
export const getWorkbenchStatus = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => workbenchStatus(context.user.id));
