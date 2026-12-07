import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("a disclosure folds read-only detail under a heading trigger", () =>
  expectIsolatedRun("test/kit.tsx", ["disclosure"], "kit disclosure behaves"));
