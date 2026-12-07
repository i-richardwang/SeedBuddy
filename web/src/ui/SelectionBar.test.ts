import { test } from "bun:test";

import { expectIsolatedRun } from "../../test/isolated";

test("a selection bar labels actions on wide screens and explains only disabled ones", () =>
  expectIsolatedRun(
    "test/selection-bar.tsx",
    ["desktop"],
    "selection bar desktop behaves",
  ));

test("a selection bar on a phone shows named icons and why a held action waits", () =>
  expectIsolatedRun(
    "test/selection-bar.tsx",
    ["mobile"],
    "selection bar mobile behaves",
  ));
