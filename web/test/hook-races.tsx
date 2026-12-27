import assert from "node:assert/strict";

import type { NavigateOptions } from "@tanstack/react-router";
import { act } from "react";

import { body, button, press, render, unmount, waitFor } from "./dom";

const {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} = await import("@tanstack/react-router");
const { useStep } = await import("../src/ui/hooks/useStep");
const { useLoadedDialog } = await import("../src/ui/hooks/useLoadedDialog");

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const gates = new Map<string, ReturnType<typeof deferred<string>>>();
const loadedDialogGates = new Map<
  string,
  ReturnType<typeof deferred<string>>
>();

const rootRoute = createRootRoute({ component: Harness });
const stepRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/items/$id",
  loader: async ({ params }) => {
    const gate = gates.get(params.id);
    if (gate) return await gate.promise;
    return params.id;
  },
  component: () => null,
});

const router = createRouter({
  routeTree: rootRoute.addChildren([stepRoute]),
  history: createMemoryHistory({ initialEntries: ["/items/0"] }),
});

const picturesOf = () => [] as const;
const itemTarget = (id: string) =>
  ({ to: "/items/$id", params: { id } }) as unknown as NavigateOptions;

function Harness() {
  const stepHook = useStep(picturesOf);
  const dialog = useLoadedDialog<{ item: string }>();

  return (
    <>
      <output data-pending={String(stepHook.pending)}>
        {router.state.location.pathname}
      </output>
      <output data-dialog-open={String(dialog.open)}>
        {dialog.last ? `${dialog.last.key}:${dialog.last.value}` : "none"}
      </output>
      <output data-dialog-loading={String(dialog.loading)}>
        {String(dialog.loading)}
      </output>
      <button type="button" onClick={() => void stepHook.step(itemTarget("a"))}>
        Step A
      </button>
      <button type="button" onClick={() => void stepHook.step(itemTarget("b"))}>
        Step B
      </button>
      <button
        type="button"
        onClick={() => void stepHook.step(itemTarget("fail"))}
      >
        Step Fail
      </button>
      <button
        type="button"
        onClick={() =>
          dialog.show(
            "item",
            () => loadedDialogGates.get("a")!.promise,
            "Load A failed",
          )
        }
      >
        Load A
      </button>
      <button
        type="button"
        onClick={() =>
          dialog.show(
            "item",
            () => loadedDialogGates.get("b")!.promise,
            "Load B failed",
          )
        }
      >
        Load B
      </button>
      <button type="button" onClick={dialog.close}>
        Close dialog
      </button>
    </>
  );
}

await router.load();
await render(<RouterProvider router={router} />);
try {
  // 1. useStep: rapid A then B -> only B navigates and clears pending.
  const gateA = deferred<string>();
  const gateB = deferred<string>();
  gates.set("a", gateA);
  gates.set("b", gateB);

  await press(button("Step A"));
  await press(button("Step B"));
  assert.equal(
    body.querySelector("[data-pending]")?.getAttribute("data-pending"),
    "true",
  );
  await act(async () => {
    gateB.resolve("b");
  });
  await waitFor(
    () => body.querySelector("[data-pending]")?.textContent === "/items/b",
    "latest step B navigates",
  );
  await act(async () => {
    gateA.resolve("a");
  });
  await act(async () => {
    await Promise.resolve();
  });
  assert.equal(
    body.querySelector("[data-pending]")?.textContent,
    "/items/b",
    "superseded step A does not override step B",
  );

  // 2. useStep: preload rejection is caught and navigation still proceeds.
  const originalPreload = router.preloadRoute.bind(router);
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    router.preloadRoute = async () => {
      throw new Error("preload failed");
    };
    await press(button("Step Fail"));
    await waitFor(
      () => body.querySelector("[data-pending]")?.textContent === "/items/fail",
      "step still navigates when preloadRoute rejects",
    );
    assert.equal(
      body.querySelector("[data-pending]")?.getAttribute("data-pending"),
      "false",
    );
    assert.deepEqual(unhandled, []);
  } finally {
    router.preloadRoute = originalPreload;
    process.off("unhandledRejection", onUnhandled);
  }

  // 3. useLoadedDialog: slow A then fast B -> B stays displayed.
  const loadA = deferred<string>();
  const loadB = deferred<string>();
  loadedDialogGates.set("a", loadA);
  loadedDialogGates.set("b", loadB);

  await press(button("Load A"));
  await press(button("Load B"));
  await act(async () => {
    loadB.resolve("value-b");
  });
  await waitFor(
    () =>
      body.querySelector("[data-dialog-open]")?.textContent === "item:value-b",
    "fast B opens dialog",
  );
  assert.equal(
    body
      .querySelector("[data-dialog-loading]")
      ?.getAttribute("data-dialog-loading"),
    "true",
    "loading stays true while slow A is still in flight",
  );
  await act(async () => {
    loadA.resolve("value-a");
  });
  await waitFor(
    () =>
      body
        .querySelector("[data-dialog-loading]")
        ?.getAttribute("data-dialog-loading") === "false",
    "loading clears once both finish",
  );
  assert.equal(
    body.querySelector("[data-dialog-open]")?.textContent,
    "item:value-b",
    "late A response does not overwrite B",
  );

  // 4. useLoadedDialog: close during in-flight load -> stays closed.
  const loadC = deferred<string>();
  loadedDialogGates.set("a", loadC);
  await press(button("Close dialog"));
  await press(button("Load A"));
  await press(button("Close dialog"));
  await act(async () => {
    loadC.resolve("value-c");
  });
  await waitFor(
    () =>
      body
        .querySelector("[data-dialog-loading]")
        ?.getAttribute("data-dialog-loading") === "false",
    "in-flight load finishes",
  );
  assert.equal(
    body.querySelector("[data-dialog-open]")?.getAttribute("data-dialog-open"),
    "false",
    "closed dialog stays closed when in-flight load resolves",
  );

  console.log("useStep and useLoadedDialog guard against stale races");
} finally {
  await unmount();
}
