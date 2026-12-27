import { createFileRoute } from "@tanstack/react-router";
import { sql } from "drizzle-orm";

import { reachBlobStore } from "../server/infra/blobs/store";
import { database } from "../server/infra/db/client";

export const Route = createFileRoute("/healthz")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const db = await database();
          await db.execute(sql`select 1`);
          await reachBlobStore();
        } catch (error) {
          console.error("Health check failed", error);
          return new Response("unavailable", { status: 503 });
        }
        return new Response("ok");
      },
    },
  },
});
