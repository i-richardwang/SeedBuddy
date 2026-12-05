import { WorkerNameTakenError } from "../../../domain/workers/errors";
import { workerRefSchema } from "../../../domain/workers/schema";
import {
  ownsPersonalWorker,
  reenrollPersonalWorker,
} from "../../workers/public";
import { httpFailure as refusal } from "./failure";
import { readSession } from "./session";

export async function handlePersonalWorkerStatus(
  request: Request,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const user = await readSession(request.headers);
  if (!user) return refusal("Sign in to check this computer", 401, headers);
  const workerId = new URL(request.url).searchParams.get("workerId");
  return Response.json(
    {
      userId: user.id,
      userName: user.name,
      workerId,
      owned: await ownsPersonalWorker(user.id, workerId),
    },
    { headers },
  );
}

export async function handlePersonalWorkerEnrollment(
  request: Request,
): Promise<Response> {
  const user = await readSession(request.headers);
  if (!user) return refusal("Sign in to enroll this computer", 401);
  // The browser account can change while Desktop is preparing the runtime for a confirmed switch.
  const expectedOwner = request.headers.get("X-Expected-Owner");
  if (expectedOwner && user.id !== expectedOwner)
    return refusal("Sign in as the selected worker owner", 412, {
      "Cache-Control": "no-store",
    });
  // Require application/json so cross-site simple requests cannot trigger session-authenticated enrollment.
  const json = request.headers
    .get("Content-Type")
    ?.startsWith("application/json");
  const named = workerRefSchema.safeParse(
    json ? await request.json().catch(() => null) : null,
  );
  if (!named.success)
    return refusal(
      'The request body must be the JSON {"workerId": "<name>"}',
      400,
    );
  try {
    return Response.json(
      {
        ...(await reenrollPersonalWorker(user.id, named.data.workerId)),
        ownerId: user.id,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof WorkerNameTakenError)
      return refusal(error.message, 409);
    throw error;
  }
}
