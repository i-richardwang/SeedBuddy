import { describe, expect, test } from "bun:test";

import { database } from "../infra/db/client";
import type { Connection } from "../infra/db/connection";
import { prepareDatabase } from "./bootstrap";

describe("preparing a connection", () => {
  test("serves the database once it is migrated", async () => {
    const db = await database();
    const connection: Connection = {
      db,
      migrate: () => Promise.resolve(),
      close: () =>
        Promise.reject(new Error("A prepared connection stays open")),
    };
    expect(await prepareDatabase(connection)).toBe(connection);
  });

  test("finishes what the migrations left to the application before it serves", async () => {
    const steps: string[] = [];
    const db = await database();
    const connection: Connection = {
      db,
      migrate: async () => {
        steps.push("migrate");
      },
      close: async () => {
        steps.push("close");
      },
    };
    const upgrade = (name: string) => async (given: typeof db) => {
      expect(given).toBe(db);
      steps.push(name);
    };
    await prepareDatabase(connection, [upgrade("first"), upgrade("second")]);
    expect(steps).toEqual(["migrate", "first", "second"]);

    const failing = () => Promise.reject(new Error("Upgrade failed"));
    await expect(prepareDatabase(connection, [failing])).rejects.toThrow(
      "Upgrade failed",
    );
    expect(steps.at(-1)).toBe("close");
  });

  test("releases the connection it cannot migrate", async () => {
    let closed = false;
    const connection: Connection = {
      db: await database(),
      migrate: () => Promise.reject(new Error("Migration failed")),
      close: () => {
        closed = true;
        return Promise.resolve();
      },
    };
    await expect(prepareDatabase(connection)).rejects.toThrow(
      "Migration failed",
    );
    expect(closed).toBe(true);
  });
});
