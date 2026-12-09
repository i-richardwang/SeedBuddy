import assert from "node:assert/strict";

import { mock } from "bun:test";
import { act } from "react";

import { body, browser, byRole, press, render, unmount, waitFor } from "./dom";

const submissions: unknown[] = [];
mock.module("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
}));
mock.module("../src/functions/training", () => ({
  getTrainingCounts: async () => ({
    confirmedTrain: 0,
    validation: 1,
    medianFrameLongEdge: null,
  }),
  createTrainingRun: async (value: unknown) => {
    submissions.push(value);
  },
}));
const { TrainDialog } = await import("../src/features/training/TrainDialog");
const { m } = await import("../src/paraglide/messages");

try {
  await render(
    <TrainDialog
      open
      onClose={() => {}}
      set={{
        model: "test",
        tags: [{ id: crypto.randomUUID(), name: "Limited training scope" }],
        confirmedTrain: 1,
        validation: 1,
        medianFrameLongEdge: 1025,
        training: {
          active: null,
          workers: [],
        },
      }}
    />,
  );
  const field = (label: string) => {
    const element = Array.from(body.querySelectorAll(".ui-form-field")).find(
      (candidate) =>
        candidate.querySelector("label")?.textContent?.includes(label),
    );
    assert.ok(element, `field ${label} exists`);
    return element;
  };
  const value = (label: string) =>
    field(label).querySelector("input")?.value.replaceAll(",", "");
  const lowest = (label: string) =>
    act(async () => {
      field(label)
        .querySelector("input")!
        .dispatchEvent(
          new browser.KeyboardEvent("keydown", { key: "Home", bubbles: true }),
        );
    });
  const group = (title: string) => {
    const element = Array.from(body.querySelectorAll("fieldset")).find(
      (candidate) => {
        const name = candidate.getAttribute("aria-labelledby");
        return (
          name !== null &&
          browser.document.getElementById(name)?.textContent === title
        );
      },
    );
    assert.ok(element, `group ${title} exists`);
    return element;
  };
  const restore = (title: string) =>
    Array.from(group(title).querySelectorAll("button")).find(
      (element) => element.textContent === m.training_restore_preset(),
    );
  const choose = async (label: string) => {
    await press(field(m.training_preset()).querySelector('[role="combobox"]'));
    await press(
      await waitFor(
        () =>
          byRole("option").find((option) =>
            option.textContent?.includes(label),
          ),
        "preset options show",
      ),
    );
  };

  const form = body.querySelector("form")!;
  const tag = Array.from(body.querySelectorAll("label span")).find(
    (element) => element.textContent === "Limited training scope",
  );
  await press(tag);
  await waitFor(
    () =>
      body.textContent?.includes(m.training_scope_counts({ train: 0, val: 1 })),
    "scoped counts arrive",
  );
  assert.ok(body.textContent?.includes(m.training_scope_required()));
  await act(async () => {
    form.dispatchEvent(
      new browser.Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  assert.equal(
    submissions.length,
    0,
    "a tag scope without confirmed training data cannot start a run",
  );
  await press(tag);
  assert.ok(
    body.textContent?.includes(m.training_scope_counts({ train: 1, val: 1 })),
  );
  const missing = byRole("status").find((element) =>
    element.textContent?.includes(m.training_worker_unavailable()),
  );
  assert.ok(
    missing &&
      missing.compareDocumentPosition(field(m.training_preset())) &
        browser.Node.DOCUMENT_POSITION_FOLLOWING,
    "the missing worker is said before any field",
  );
  const advanced = group(m.training_advanced_parameters()).querySelector(
    "[aria-expanded]",
  );
  assert.equal(
    advanced?.getAttribute("aria-expanded"),
    "false",
    "advanced parameters start closed",
  );
  assert.ok(!body.textContent?.includes(m.parameter_nbs()));
  assert.ok(!body.textContent?.includes(m.parameter_patience()));
  await press(advanced);
  assert.equal(value(m.parameter_batch()), "");
  assert.equal(
    field(m.parameter_batch()).querySelector("input")?.placeholder,
    m.auto_label(),
  );
  assert.equal(value(m.parameter_imgsz()), "1056");
  await lowest(m.parameter_lr0());
  await choose(m.training_preset_fast());
  assert.equal(value(m.parameter_lr0()), "0.00001");
  assert.equal(value(m.parameter_tile()), "640");
  assert.ok(restore(m.training_parameters_group()));
  await press(advanced);
  await act(async () => {
    form.dispatchEvent(
      new browser.Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  assert.deepEqual(submissions, [
    {
      data: {
        model: "test",
        tags: [],
        presetId: "fast",
        overrides: { lr0: 0.00001 },
        targetWorkerId: null,
      },
    },
  ]);
  await render(
    <TrainDialog
      key="personal"
      open
      onClose={() => {}}
      set={{
        model: "personal-test",
        tags: [],
        confirmedTrain: 1,
        validation: 1,
        medianFrameLongEdge: 1025,
        training: {
          active: null,
          workers: [
            {
              workerId: "shared-cpu",
              personal: false,
              online: true,
              hardware: {
                accelerator: "cpu",
                deviceName: "CPU",
                memoryBytes: 32 * 1024 ** 3,
                precision: "fp32",
              },
            },
            {
              workerId: "desktop",
              personal: true,
              online: true,
              hardware: {
                accelerator: "mps",
                deviceName: "Apple M1 Pro",
                memoryBytes: 11 * 1024 ** 3,
                precision: "bf16",
              },
            },
          ],
        },
      }}
    />,
  );
  assert.equal(
    body.textContent?.includes(m.training_worker_unavailable()),
    false,
  );
  assert.ok(body.textContent?.includes(m.training_worker_personal_hint()));
  assert.ok(field(m.worker_label()).textContent?.includes("desktop"));
  assert.ok(
    field(m.worker_label()).textContent?.includes("Apple M1 Pro (11 GiB)"),
  );
  assert.ok(body.textContent?.includes(m.training_guard_mps()));
  await act(async () => {
    body
      .querySelector("form")!
      .dispatchEvent(
        new browser.Event("submit", { bubbles: true, cancelable: true }),
      );
  });
  assert.deepEqual(submissions[1], {
    data: {
      model: "personal-test",
      tags: [],
      presetId: "standard",
      overrides: {},
      targetWorkerId: "desktop",
    },
  });
  await choose(m.training_preset_fast());
  assert.ok(!body.textContent?.includes(m.training_guard_mps()));
  console.log("training presets behave");
} finally {
  await unmount();
}
