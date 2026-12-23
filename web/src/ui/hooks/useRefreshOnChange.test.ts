import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("a page reloads only when its probe's answer changes", () =>
  expectIsolatedRun(
    "test/refresh-on-change.tsx",
    [],
    "the route reloads only when the probe's answer changes",
  ));
