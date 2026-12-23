import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("guided photos go to one unit after another", () =>
  expectIsolatedRun("test/unit-capture.tsx", [], "photos follow their units"));
