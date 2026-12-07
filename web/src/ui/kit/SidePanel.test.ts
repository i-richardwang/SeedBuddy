import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("a collapsible side panel section toggles its body under a heading", () =>
  expectIsolatedRun(
    "test/kit.tsx",
    ["sidePanelSection"],
    "kit sidePanelSection behaves",
  ));

test("a side panel view takes over the body and Back returns to the sections", () =>
  expectIsolatedRun(
    "test/kit.tsx",
    ["sidePanelView"],
    "kit sidePanelView behaves",
  ));
