import assert from "node:assert/strict";

import { act } from "react";

import { body, browser, render, unmount, waitFor } from "./dom";

const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
  await import("@tanstack/react-router");
const { useRefreshOnChange } =
  await import("../src/ui/hooks/useRefreshOnChange");

const INTERVAL_MS = 5;

let stamp = "one";
let enabled = true;
let loads = 0;
let probes = 0;
let answer = async () => stamp;

const route = createRootRoute({
  loader: () => {
    loads++;
    return { stamp, enabled };
  },
  component: function Page() {
    const shown: { stamp: string; enabled: boolean } = route.useLoaderData();
    useRefreshOnChange(
      () => {
        probes++;
        return answer();
      },
      shown.stamp,
      INTERVAL_MS,
      shown.enabled,
    );
    return <output>{shown.stamp}</output>;
  },
});
const router = createRouter({
  routeTree: route,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const shown = () => body.querySelector("output")?.textContent;
const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
async function asked(times: number) {
  const target = probes + times;
  await waitFor(() => probes >= target, `the page asks ${times} more times`);
}
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(browser.document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

await router.load();
await render(<RouterProvider router={router} />);
try {
  assert.equal(shown(), "one");
  const loaded = loads;

  await asked(10);
  assert.equal(loads, loaded, "an unchanged answer never reloads the route");

  answer = async () => {
    throw new Error("offline");
  };
  await asked(5);
  assert.equal(loads, loaded, "a failed probe never reloads the route");

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  answer = async () => {
    await held;
    return stamp;
  };
  await asked(1);
  const outstanding = probes;
  await wait(INTERVAL_MS * 6);
  assert.equal(probes, outstanding, "a slow probe is not asked again");
  setVisibility("hidden");
  stamp = "two";
  answer = async () => stamp;
  await act(async () => release());
  assert.equal(
    loads,
    loaded,
    "a response arriving in a hidden tab cannot reload it",
  );

  await wait(INTERVAL_MS * 2);
  const hidden = probes;
  await wait(INTERVAL_MS * 6);
  assert.equal(probes, hidden, "a hidden page does not ask");
  assert.equal(loads, loaded);

  setVisibility("visible");
  await waitFor(() => shown() === "two", "a changed answer reloads the route");
  assert.equal(loads, loaded + 1, "one change reloads once");
  await asked(10);
  assert.equal(loads, loaded + 1, "the reload settles the page");

  const stale = new Promise<string>((resolve) => {
    release = () => resolve("two");
  });
  answer = () => stale;
  await asked(1);
  enabled = false;
  stamp = "three";
  await act(async () => {
    await router.invalidate();
  });
  await waitFor(() => shown() === "three", "the last change arrives");
  const settled = loads;
  await act(async () => release());
  assert.equal(
    loads,
    settled,
    "a probe from a previous page state cannot reload it",
  );
  const finished = probes;
  await wait(INTERVAL_MS * 6);
  assert.equal(probes, finished, "a page waiting for nothing does not ask");

  console.log("the route reloads only when the probe's answer changes");
} finally {
  await unmount();
}
