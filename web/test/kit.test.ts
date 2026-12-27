import { test } from "bun:test";

import { expectIsolatedRun } from "./isolated";

test("all UI kit scenarios behave in a single isolated DOM process", () =>
  expectIsolatedRun("test/kit.tsx", ["all"], "kit all behaves"));
