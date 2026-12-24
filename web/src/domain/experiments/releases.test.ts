import { expect, test } from "bun:test";

import { releaseRequestSchema } from "./releases";

const EXPERIMENT = "00000000-0000-4000-8000-000000000001";

test("a release needs a label of its own, up to 120 characters", () => {
  const parse = (label: string) =>
    releaseRequestSchema.safeParse({ experiment: EXPERIMENT, label });
  expect(parse("  Submission  ").data).toEqual({
    experiment: EXPERIMENT,
    label: "Submission",
    note: "",
  });
  expect(parse("x".repeat(120)).success).toBe(true);
  for (const label of ["", "   ", "x".repeat(121)])
    expect(parse(label).success, JSON.stringify(label)).toBe(false);
});
