import type { z } from "zod";

import type { timestampSchema } from "../time";

const WORKER_PRESENCES = ["online", "stale", "offline"] as const;

export type WorkerPresence = (typeof WORKER_PRESENCES)[number];

export const WORKER_ONLINE_SECONDS = 30;
export const WORKER_STALE_SECONDS = 90;
/**
 * How long a session keeps its work without a heartbeat. It outlasts the online and stale
 * windows, so work never moves while its worker still looks reachable. Workers beat every 20
 * seconds and retry until it lapses, which rides out a server restart. A crashed worker that
 * comes back starts a new session and does not wait for it.
 */
export const WORKER_SESSION_LEASE_SECONDS = 180;

function secondsSince(
  timestamp: z.infer<typeof timestampSchema>,
  at: Date,
): number {
  return (at.getTime() - Date.parse(timestamp)) / 1000;
}

export function workerPresence(
  lastSeenAt: z.infer<typeof timestampSchema>,
  at: Date,
): WorkerPresence {
  const age = secondsSince(lastSeenAt, at);
  if (age <= WORKER_ONLINE_SECONDS) return "online";
  return age <= WORKER_STALE_SECONDS ? "stale" : "offline";
}
