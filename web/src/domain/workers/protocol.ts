/** Wire protocol version between workers and server (exact match required; bump on breaking changes). */
export const WORKER_PROTOCOL = 5;

export const WORKER_PROTOCOL_HEADER = "SeedBuddy-Worker-Protocol";

export const WORKER_SESSION_HEADER = "SeedBuddy-Worker-Session";
export const WORKER_ATTEMPT_HEADER = "SeedBuddy-Attempt";
