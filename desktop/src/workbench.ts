import { createHash } from "node:crypto";

import Ajv2020 from "ajv/dist/2020";

import host from "../../src/seedctl/contracts/host-protocol.json";
import schema from "../../src/seedctl/contracts/worker-package.schema.json";
import type { WorkerPackageDescription } from "../../web/src/domain/workers/package";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type WorkerPackage = WorkerPackageDescription;
export class IncompatibleRuntime extends Error {}
export const HOST_PROTOCOL = host.hostProtocol;
export type Enrollment =
  | { kind: "enrolled"; token: string; ownerId?: string }
  | { kind: "signed-out" }
  | { kind: "owner-changed" }
  | { kind: "taken" };
const validPackage = new Ajv2020().compile<WorkerPackage>(schema);
const ANSWER_MS = 10_000;
const DOWNLOAD_MS = 5 * 60_000;

const within = (ms: number, signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)]);

export function parseServer(input: string): string | null {
  const typed = input.trim();
  if (!typed) return null;
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed)
    ? typed
    : `https://${typed}`;
  const url = URL.parse(address);
  return url?.protocol === "https:" || url?.protocol === "http:"
    ? url.origin
    : null;
}

async function fieldsOf(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

export function answers(fetch: Fetch, server: string): Promise<boolean> {
  return fetch(`${server}/healthz`, {
    redirect: "error",
    signal: AbortSignal.timeout(ANSWER_MS),
  }).then(
    (response) => response.ok,
    () => false,
  );
}

export async function describePackage(
  fetch: Fetch,
  server: string,
  signal: AbortSignal,
): Promise<WorkerPackage | null> {
  const response = await fetch(`${server}/worker-package.json`, {
    signal: within(ANSWER_MS, signal),
  });
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error(
      `The workbench did not describe its Worker package (${response.status})`,
    );
  const body = await fieldsOf(response);
  const { hostProtocol } = body;
  if (hostProtocol !== HOST_PROTOCOL)
    throw new IncompatibleRuntime(
      "This workbench and Desktop use different Worker host protocols. Update the workbench and Desktop before serving.",
    );
  if (!validPackage(body))
    throw new Error("The workbench described no Worker package this app reads");
  return body;
}

export async function downloadPackage(
  fetch: Fetch,
  server: string,
  { filename, digest }: Pick<WorkerPackage, "filename" | "digest">,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetch(`${server}/worker-package/${filename}`, {
    signal: within(DOWNLOAD_MS, signal),
  });
  if (!response.ok)
    throw new Error(
      `The workbench did not send its Worker package (${response.status})`,
    );
  const content = new Uint8Array(await response.arrayBuffer());
  if (createHash("sha256").update(content).digest("hex") !== digest)
    throw new Error(
      "The Worker package is not the one the workbench described",
    );
  return content;
}

/** Enrolls workerName for the signed-in account; re-enrolling the same name rotates its token. */
export async function enroll(
  fetch: Fetch,
  server: string,
  workerName: string,
  signal: AbortSignal,
  expectedOwnerId?: string | null,
): Promise<Enrollment> {
  const response = await fetch(`${server}/api/personal-workers`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(expectedOwnerId && { "X-Expected-Owner": expectedOwnerId }),
    },
    body: JSON.stringify({ workerId: workerName }),
    signal: within(ANSWER_MS, signal),
  });
  if (response.status === 401) return { kind: "signed-out" };
  if (response.status === 412) return { kind: "owner-changed" };
  if (response.status === 409) return { kind: "taken" };
  if (!response.ok)
    throw new Error(
      `The workbench did not enroll this computer (${response.status})`,
    );
  const { token, ownerId: enrolledOwner } = await fieldsOf(response);
  if (typeof token !== "string" || !token)
    throw new Error("The workbench enrolled this computer without a token");
  return {
    kind: "enrolled",
    token,
    ...(typeof enrolledOwner === "string" &&
      enrolledOwner && { ownerId: enrolledOwner }),
  };
}

export async function personalWorkerStatus(
  fetch: Fetch,
  server: string,
  workerName: string,
) {
  const url = new URL("/api/personal-workers", server);
  url.searchParams.set("workerId", workerName);
  const response = await fetch(url.href, {
    credentials: "include",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (response.status === 401) return null;
  if (!response.ok)
    throw new Error(`Worker ownership check failed (${response.status})`);
  const { userId, userName, owned, workerId } = await fieldsOf(response);
  if (
    typeof userId !== "string" ||
    typeof userName !== "string" ||
    typeof owned !== "boolean" ||
    workerId !== workerName
  )
    throw new Error("Invalid Worker ownership response");
  return { userId, userName, owned };
}
