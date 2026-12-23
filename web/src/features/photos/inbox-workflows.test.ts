import { test } from "bun:test";

import { expectIsolatedRun } from "../../../test/isolated";

test("selected inbox photos go to an observation or a model's samples, or leave the inbox", () =>
  expectIsolatedRun("test/inbox-workflows.tsx", [], "Inbox workflows passed"));
