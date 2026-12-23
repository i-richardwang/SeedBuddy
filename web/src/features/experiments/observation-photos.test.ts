import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("observation forms cannot submit an inbox photo still being checked", () =>
  expectIsolatedRun(
    "test/observation-photos.tsx",
    [],
    "inbox submission is gated",
  ));

test("a unit submits only the selected inbox photo when the choice changes", () =>
  expectIsolatedRun(
    "test/observation-photos.tsx",
    ["single"],
    "single photo assignment uses the selected radio",
  ));

test("a sorted batch pairs with units in order, leaving units without a photo blank", () =>
  expectIsolatedRun(
    "test/observation-photos.tsx",
    ["batch"],
    "a sorted batch pairs in the order of its dishes",
  ));
