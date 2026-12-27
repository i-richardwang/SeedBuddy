import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("useStep and useLoadedDialog guard against stale races", () =>
  expectIsolatedRun(
    "test/hook-races.tsx",
    [],
    "useStep and useLoadedDialog guard against stale races",
  ));
