import assert from "node:assert/strict";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";

import type {
  ExperimentFrame,
  UnitPage,
} from "../src/domain/experiments/read-model";
import { observation, records } from "../src/domain/experiments/testing";
import { UnitsTable } from "../src/features/experiments/UnitsTable";
import { m } from "../src/paraglide/messages";
import { body, browser, byRole, press, render, unmount, waitFor } from "./dom";

const source = records();
const first = observation(1);
const unit = {
  id: "unit-1",
  code: "A1",
  treatment: "t-1",
  events: [],
  baseline: null,
  initialCount: null,
};
const firstTreatment = {
  id: "t-1",
  name: "Control",
  note: "",
  factor: null,
  position: 1,
  units: 1,
  hasRecords: false,
};
const secondTreatment = {
  id: "t-2",
  name: "High salt",
  note: "",
  factor: null,
  position: 2,
  units: 1,
  hasRecords: false,
};
const frame: ExperimentFrame = {
  experiment: { ...source.experiment, id: "exp-1", syncSamples: false },
  model: source.model,
  defaultVersionId: "v1",
  effectiveVersionId: "v1",
  hasRecords: false,
  releases: 0,
  treatments: [firstTreatment, secondTreatment],
  observations: [
    {
      ...first,
      manualCoverage: null,
      photographed: 0,
      available: 2,
      vacant: 2,
    },
  ],
  progress: { photographs: 1, waiting: 0, waitingDigest: "" },
  pendingAiImages: 0,
  firstPendingUnit: null,
  firstPendingObservation: null,
};

let listDelayMs = 0;
const detailDelayMs = 450;
const unitPage = (search: Record<string, unknown>): UnitPage => ({
  rows: [
    {
      unit,
      baseline: null,
      cells: [
        {
          observation: first.id,
          image: null,
          manual: null,
          reading: null,
          unfoundClasses: [],
          exclusion: null,
          denominator: null,
          rate: null,
          countDrop: null,
        },
      ],
    },
  ],
  treatment: typeof search.treatment === "string" ? search.treatment : null,
  query: typeof search.q === "string" ? search.q : undefined,
  total: 3,
  page: typeof search.page === "number" ? search.page : 1,
  pageSize: typeof search.size === "number" ? search.size : 50,
  pages: 3,
});

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const expRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/experiments/$experiment",
  validateSearch: (search: Record<string, unknown>) => ({
    q: typeof search.q === "string" ? search.q : undefined,
    treatment:
      typeof search.treatment === "string" ? search.treatment : undefined,
    page: typeof search.page === "number" ? search.page : 1,
    size: typeof search.size === "number" ? search.size : 50,
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    if (listDelayMs > 0) await new Promise((r) => setTimeout(r, listDelayMs));
    return unitPage(deps);
  },
  component: function ExpList() {
    const units = expRoute.useLoaderData();
    return (
      <UnitsTable
        frame={frame}
        units={units}
        onPage={(next, options) =>
          void router.navigate({
            to: expRoute.fullPath,
            params: { experiment: "exp-1" },
            search: (previous) => ({ ...previous, ...next }),
            replace: options?.replace,
          })
        }
      />
    );
  },
});
const unitRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/experiments/$experiment/$unit",
  loader: async ({ params }) => {
    if (detailDelayMs > 0) {
      await new Promise((r) => setTimeout(r, detailDelayMs));
    }
    return { unit: params.unit };
  },
  component: function UnitDetailPage() {
    const { unit } = unitRoute.useLoaderData();
    return <div data-detail={unit}>Unit detail {unit}</div>;
  },
});

const routeTree = rootRoute.addChildren([expRoute, unitRoute]);
const history = createMemoryHistory({ initialEntries: ["/experiments/exp-1"] });
const router = createRouter({ routeTree, history });
await router.load();
await render(<RouterProvider router={router} />);

const typeInto = async (
  input: NonNullable<ReturnType<typeof body.querySelector>>,
  value: string,
) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      browser.HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new browser.Event("input", { bubbles: true }));
  });
};
const settle = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
const searchInput = () =>
  body.querySelector(`input[aria-label="${m.experiment_units_search()}"]`)!;

// 1. Clicking a unit link within the 200ms debounce window with a slow detail loader must not bounce back.
await typeInto(searchInput(), "undo-test");
await settle(40);
const link = body.querySelector("a");
assert.ok(link, "unit link must be rendered");
await press(link);
await settle(600);
assert.equal(
  router.state.location.pathname,
  `/experiments/exp-1/${unit.id}`,
  "pending search must not undo a click on a unit link while the detail loader is pending",
);
assert.ok(
  body.querySelector(`[data-detail="${unit.id}"]`),
  "unit detail route renders cleanly",
);

// 2. With a slow list loader, typing while our own search or treatment commit is in flight preserves newer typing.
listDelayMs = 260;
await act(async () => {
  await router.navigate({
    to: "/experiments/$experiment",
    params: { experiment: "exp-1" },
  });
});
await waitFor(
  () =>
    !!body.querySelector(`input[aria-label="${m.experiment_units_search()}"]`),
  "units table mounts again",
);
await press(body.querySelector(`[aria-label="${m.treatment_label()}"]`));
await press(
  await waitFor(
    () =>
      byRole("option").find((opt) => opt.textContent?.includes("High salt")),
    "treatment options open",
  ),
);
await typeInto(searchInput(), "after");
await settle(230);
await typeInto(searchInput(), "newer");
// Background polling invalidation while "after" is still pending emits hrefChanged: true for the same pending URL.
await act(async () => {
  void router.invalidate();
});
await settle(650);
assert.equal(
  (searchInput() as unknown as { value: string }).value,
  "newer",
  "real router preserves newer typing across pending treatment + search loaders and mid-flight invalidation",
);
assert.equal(router.state.location.search.treatment, secondTreatment.id);
assert.equal(router.state.location.search.q, "newer");

// 3. History Back cancels a pending draft search and restores the history query.
listDelayMs = 0;
await act(async () => {
  await router.navigate({
    to: "/experiments/$experiment",
    params: { experiment: "exp-1" },
    search: { treatment: undefined, q: "second", page: 1, size: 50 },
  });
});
await waitFor(
  () => (searchInput() as unknown as { value: string }).value === "second",
  "second query synced",
);
await typeInto(searchInput(), "abandoned");
await act(async () => {
  history.back();
});
await settle(250);
assert.equal(
  router.state.location.search.q,
  "newer",
  "pending search must not overwrite history back navigation",
);
assert.equal(
  (searchInput() as unknown as { value: string }).value,
  "newer",
  "history back restores the prior search query",
);

await unmount();
console.log("Units table real router passed");
