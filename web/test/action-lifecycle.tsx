import assert from "node:assert/strict";

import { act, useState } from "react";

import { body, button, press, render, unmount, waitFor } from "./dom";

const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
  await import("@tanstack/react-router");
const { useAsyncAction } = await import("../src/ui/hooks/useAsyncAction");
const { useConfirmDestructive } = await import("../src/ui/confirmDestructive");
const { FormDialog } = await import("../src/ui/FormDialog");
const { Button } = await import("../src/ui/kit/Button");
const { ModalHost } = await import("../src/ui/kit/Modal");
const { Toaster, toast } = await import("../src/ui/kit/Toast");
const { m } = await import("../src/paraglide/messages");

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let stored = 0;
let loads = 0;
let write = deferred();
let success = deferred();
let reload: ReturnType<typeof deferred> | undefined;
let failure: "write" | "success" | null = null;
let invalidate: false | undefined;
let completedSuccess = false;
let inlineRuns: Array<{ promise: Promise<number>; fail: boolean }> = [];

function nextInlineWork() {
  const entry = inlineRuns.shift();
  if (!entry) return save();
  return entry.promise.then((value) => {
    if (entry.fail) throw new Error(`Inline refused ${value}`);
    return value;
  });
}

async function save() {
  await write.promise;
  if (failure === "write") throw new Error("Write refused");
  return ++stored;
}

async function afterSave(value: number) {
  await success.promise;
  if (failure === "success") throw new Error("Completion refused");
  toast.success(`Saved ${value}`);
  completedSuccess = true;
}

const route = createRootRoute({
  loader: async () => {
    loads++;
    await reload?.promise;
    return stored;
  },
  component: Harness,
});
const router = createRouter({
  routeTree: route,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

function Harness() {
  const revision = route.useLoaderData();
  const action = useAsyncAction();
  const inlineAction = useAsyncAction({ report: "inline" });
  const confirmDestructive = useConfirmDestructive();
  const [open, setOpen] = useState(false);
  return (
    <>
      <output>Revision {revision}</output>
      {inlineAction.error ? (
        <div role="alert" data-inline-error="">
          {`${inlineAction.error.title}: ${inlineAction.error.description}`}
        </div>
      ) : null}
      <Button
        loading={inlineAction.busy}
        onClick={() =>
          void inlineAction.run(nextInlineWork, "Inline save failed", {
            invalidate: false,
          })
        }
      >
        Save inline
      </Button>
      <button
        type="button"
        onClick={() =>
          void inlineAction.run(nextInlineWork, "Inline save failed", {
            invalidate: false,
          })
        }
      >
        Save inline overlapping
      </button>
      <Button onClick={inlineAction.clearError}>Clear inline</Button>
      <Button loading={action.busy} onClick={() => setOpen(true)}>
        Edit
      </Button>
      <Button
        onClick={() =>
          confirmDestructive({
            title: "Remove record?",
            confirmLabel: "Remove",
            failure: "Record not removed",
            onConfirm: async () => {
              await save();
            },
            onSuccess: () => afterSave(stored),
            invalidate,
          })
        }
      >
        Ask to remove
      </Button>
      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Edit record"
        okText="Save"
        formId="save"
        busy={action.busy}
      >
        <form
          id="save"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(save, "Save failed", {
              invalidate,
              onSuccess: async (value) => {
                await afterSave(value);
                setOpen(false);
              },
            });
          }}
        />
      </FormDialog>
      <ModalHost />
      <Toaster />
    </>
  );
}

const busy = (label: string) =>
  button(label)?.getAttribute("aria-busy") === "true";
const visibleRevision = () => body.querySelector("output")?.textContent;
const dialog = () => body.querySelector('.ui-modal-popup[role="dialog"]');
const toastText = () =>
  Array.from(body.querySelectorAll(".ui-toast-description")).map(
    (node) => node.textContent,
  );
async function clearToasts() {
  for (const close of Array.from(body.querySelectorAll(".ui-toast-close")))
    await press(close);
  await waitFor(() => toastText().length === 0, "toasts close");
}
async function resolve(gate: ReturnType<typeof deferred>) {
  await act(async () => {
    gate.resolve();
  });
}

const originalConsoleError = console.error;
const loggedErrors: unknown[] = [];
console.error = (...args: unknown[]) => loggedErrors.push(args);

await router.load();
await render(<RouterProvider router={router} />);
try {
  for (const kind of ["form", "confirmation"] as const) {
    const label = kind === "form" ? "Save" : "Remove";
    const open = async () => {
      await press(button(kind === "form" ? "Edit" : "Ask to remove"));
      await waitFor(() => button(label), "the dialog opens");
    };
    for (const stage of ["write", "success", null] as const) {
      loggedErrors.length = 0;
      write = deferred();
      success = deferred();
      completedSuccess = false;
      failure = stage;
      const before = visibleRevision();
      const loaded = loads;
      await open();
      await press(button(label));
      assert.ok(busy(label), "the command spins during the write");
      assert.equal(
        button(m.ui_cancel())?.getAttribute("aria-disabled"),
        "true",
      );
      await press(button(m.ui_cancel()));
      assert.ok(dialog(), "a busy dialog cannot close");
      await resolve(write);
      if (stage !== "write") {
        assert.ok(busy(label), "the command stays busy throughout onSuccess");
        assert.equal(loads, loaded, "reload waits for onSuccess");
        assert.equal(visibleRevision(), before);
        assert.equal(toastText().length, 0);
      }
      if (stage === null) reload = deferred();
      await resolve(success);
      if (stage === "write") {
        await waitFor(() => !busy(label), "failure makes retry available");
        assert.ok(dialog(), "failure keeps the dialog open");
        if (kind === "confirmation")
          assert.equal(
            body.querySelector(".ui-toast-title")?.textContent,
            "Record not removed",
          );
        assert.deepEqual(toastText(), ["Write refused"]);
        assert.equal(loads, loaded, "failure does not invalidate the route");
        assert.equal(visibleRevision(), before);
        await press(button(m.ui_cancel()));
      } else if (stage === "success") {
        await waitFor(
          () => loads > loaded,
          "post-commit onSuccess error still invalidates the route",
        );
        assert.deepEqual(
          toastText(),
          [],
          "post-commit onSuccess error does not emit write failure toast",
        );
        assert.ok(
          loggedErrors.length >= 1,
          "post-commit onSuccess error is logged",
        );
        if (kind === "confirmation") {
          await waitFor(
            () => !dialog(),
            "committed confirmation closes even if onSuccess throws",
          );
        } else {
          await waitFor(() => !busy(label), "command clears busy after reload");
          await press(button(m.ui_cancel()));
        }
      } else {
        await waitFor(
          () => loads > loaded,
          "success invalidates the route by default",
        );
        assert.ok(completedSuccess);
        assert.deepEqual(toastText(), [`Saved ${stored}`]);
        assert.equal(
          visibleRevision(),
          before,
          "the old route remains until the reload completes",
        );
        await resolve(reload!);
        reload = undefined;
        await waitFor(
          () => visibleRevision() === `Revision ${stored}`,
          "the route shows the write",
        );
      }
      await waitFor(() => !dialog(), "the dialog closes");
      await clearToasts();
    }
    invalidate = false;
    write = deferred();
    success = deferred();
    const loaded = loads;
    const before = visibleRevision();
    await open();
    await press(button(label));
    await resolve(write);
    await resolve(success);
    await waitFor(
      () => !dialog(),
      "success closes without invalidation when opted out",
    );
    assert.equal(loads, loaded);
    assert.equal(visibleRevision(), before);
    assert.deepEqual(toastText(), [`Saved ${stored}`]);
    await clearToasts();
    invalidate = undefined;
  }

  // Post-commit router.invalidate() failure does not report write failure and still closes confirmation.
  const originalInvalidate = router.invalidate.bind(router);
  loggedErrors.length = 0;
  router.invalidate = async () => {
    loads += 1;
    throw new Error("Reload refused");
  };
  try {
    write = deferred();
    success = deferred();
    failure = null;
    const loaded = loads;
    await press(button("Ask to remove"));
    await waitFor(() => button("Remove"), "confirmation opens");
    await press(button("Remove"));
    await resolve(write);
    await resolve(success);
    await waitFor(
      () => loads > loaded && !dialog(),
      "committed confirmation closes even if router.invalidate throws",
    );
    assert.deepEqual(
      toastText(),
      [`Saved ${stored}`],
      "invalidate failure does not emit write failure toast",
    );
    assert.ok(loggedErrors.length >= 1, "invalidate failure is logged");
    await clearToasts();
  } finally {
    router.invalidate = originalInvalidate;
    failure = null;
  }

  // Inline error mode captures one structured error and suppresses the global toast.
  write = deferred();
  failure = "write";
  await press(button("Save inline"));
  await resolve(write);
  await waitFor(
    () => body.querySelector("[data-inline-error]") !== null,
    "inline error appears",
  );
  assert.equal(
    body.querySelector("[data-inline-error]")?.textContent,
    "Inline save failed: Write refused",
  );
  assert.equal(toastText().length, 0, "inline mode suppresses error toast");
  await press(button("Clear inline"));
  assert.equal(body.querySelector("[data-inline-error]"), null);

  // Overlapping runs keep busy true until all finish and ignore stale inline errors.
  const firstRun = deferred();
  const secondRun = deferred();
  inlineRuns = [
    { promise: firstRun.promise.then(() => 1), fail: true },
    { promise: secondRun.promise.then(() => 2), fail: false },
  ];
  await press(button("Save inline"));
  await press(button("Save inline overlapping"));
  assert.equal(inlineRuns.length, 0, "both overlapping calls started");
  assert.ok(busy("Save inline"), "overlapping calls start busy");
  await resolve(secondRun);
  assert.ok(
    busy("Save inline"),
    "busy stays true while earlier overlapping call is still in flight",
  );
  await resolve(firstRun);
  await waitFor(
    () => !busy("Save inline"),
    "busy clears once all overlapping calls finish",
  );
  assert.equal(
    body.querySelector("[data-inline-error]"),
    null,
    "stale failing call does not overwrite newer call state",
  );

  // Clearing inline error invalidates an in-flight failing call.
  const clearedRun = deferred();
  inlineRuns = [{ promise: clearedRun.promise.then(() => 3), fail: true }];
  await press(button("Save inline"));
  await press(button("Clear inline"));
  await resolve(clearedRun);
  await waitFor(() => !busy("Save inline"), "cleared run finishes");
  assert.equal(
    body.querySelector("[data-inline-error]"),
    null,
    "in-flight failure after clearError does not restore stale error",
  );

  console.log("action completion preserves failure and success lifetimes");
} finally {
  console.error = originalConsoleError;
  await unmount();
}
