import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("clicking the drop zone outside its button opens the file chooser once", () =>
  expectIsolatedRun("test/kit.tsx", ["dropZone"], "kit dropZone behaves"));
