import { describe, expect, test } from "bun:test";

import { modelRequestSchema } from "./schema";

const base = {
  id: "custom-detector",
  name: "Custom detector",
  classes: ["seed"],
};

describe("modelRequestSchema", () => {
  test("accepts omitted and valid partial annotation settings", () => {
    for (const annotation of [
      undefined,
      {},
      { halo: 512 },
      { coreSize: 64 },
      { coreSize: 32 },
      { coreSize: 200, halo: 200 },
      { coreSize: 200, halo: 100, displayScale: 2, instructions: "Count all" },
    ]) {
      const parsed = modelRequestSchema.safeParse({
        ...base,
        ...(annotation !== undefined && { annotation }),
      });
      expect(parsed.success, JSON.stringify(annotation)).toBe(true);
    }
  });

  test("rejects halo larger than coreSize against both explicit values and defaults", () => {
    for (const annotation of [
      { halo: 513 },
      { halo: 600 },
      { coreSize: 16 },
      { coreSize: 200, halo: 300 },
    ]) {
      const parsed = modelRequestSchema.safeParse({ ...base, annotation });
      expect(parsed.success, JSON.stringify(annotation)).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues).toContainEqual(
          expect.objectContaining({
            path: ["annotation"],
            message: "Context cannot exceed core size",
          }),
        );
      }
    }
  });
});
