import assert from "node:assert/strict";

import { act, useState } from "react";

import {
  body,
  browser,
  button,
  byRole,
  press,
  pressKey,
  render,
  unmount,
  waitFor,
} from "./dom";

const scenarios: Record<string, () => Promise<void>> = {
  async modal() {
    const { Modal } = await import("../src/ui/kit/Modal");
    function Dialog({ open }: { open: boolean }) {
      return (
        <Modal open={open} title="Rename" okText="Save" onClose={() => {}}>
          <input data-field="name" />
        </Modal>
      );
    }
    await render(<Dialog open />);
    assert.ok(body.querySelector("[data-field=name]"), "an open dialog shows");
    await render(<Dialog open={false} />);
    await waitFor(
      () => body.querySelector("[data-field=name]") === null,
      "a closed dialog unmounts its body, so reopening starts a fresh form",
    );
  },

  async select() {
    const { Select } = await import("../src/ui/kit/Select");
    const chosen: string[] = [];
    function Field() {
      const [value, setValue] = useState("a");
      return (
        <Select
          aria-label="Letter"
          options={[
            { label: "Alpha", value: "a" },
            { label: "Beta", value: "b" },
          ]}
          value={value}
          onChange={(next) => {
            chosen.push(next);
            setValue(next);
          }}
        />
      );
    }
    await render(<Field />);
    await press(body.querySelector('[aria-label="Letter"]'));
    const beta = await waitFor(
      () =>
        byRole("option").find((option) => option.textContent?.includes("Beta")),
      "the options show",
    );
    await press(beta);
    assert.deepEqual(chosen, ["b"], "choosing an option reports its value");
  },

  async toolbarSelect() {
    const { Select } = await import("../src/ui/kit/Select");
    const { Toolbar, ToolbarButton } = await import("../src/ui/kit/Toolbar");
    const { ActionIcon } = await import("../src/ui/kit/ActionIcon");
    const { Lock } = await import("lucide-react");
    const chosen: string[] = [];
    await render(
      <Toolbar aria-label="Photo controls">
        <ToolbarButton render={<ActionIcon icon={Lock} title="Lock" />} />
        <Select
          aria-label="Day"
          triggerRender={<ToolbarButton />}
          value="a"
          options={[
            { value: "a", label: "First" },
            { value: "b", label: "Second" },
          ]}
          onChange={(value) => chosen.push(value)}
        />
      </Toolbar>,
    );
    const lock = body.querySelector('[aria-label="Lock"]');
    const day = body.querySelector('[aria-label="Day"]');
    assert.ok(lock && day);
    assert.equal(
      body.querySelector("button button"),
      null,
      "composition creates one native button per control",
    );
    await act(async () => (lock as unknown as HTMLElement).focus());
    await pressKey("ArrowRight");
    assert.equal(
      browser.document.activeElement,
      day,
      "toolbar arrows reach the day selector",
    );
    await press(day);
    const second = await waitFor(
      () => byRole("option").find((option) => option.textContent === "Second"),
      "day choices open",
    );
    await press(second);
    assert.deepEqual(chosen, ["b"]);
  },

  async dropdownMenu() {
    const { DropdownMenu } = await import("../src/ui/kit/DropdownMenu");
    const { Button } = await import("../src/ui/kit/Button");
    const ran: string[] = [];
    await render(
      <DropdownMenu
        items={[
          { key: "edit", label: "Edit", onClick: () => ran.push("edit") },
          { type: "divider" },
          {
            key: "delete",
            label: "Delete",
            danger: true,
            onClick: () => ran.push("delete"),
          },
        ]}
      >
        <Button aria-label="Actions" />
      </DropdownMenu>,
    );
    assert.equal(byRole("menuitem").length, 0, "a closed menu has no items");
    await press(body.querySelector('[aria-label="Actions"]'));
    await waitFor(
      () => byRole("menuitem").length === 2,
      "the trigger opens the menu",
    );
    await press(
      byRole("menuitem").find((item) => item.textContent === "Delete"),
    );
    assert.deepEqual(ran, ["delete"], "an item runs its onClick");
  },

  async table() {
    const { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } =
      await import("../src/ui/kit/Table");
    function List({ rows }: { rows: string[] }) {
      return (
        <Table
          aria-label="Letters"
          empty={
            rows.length === 0 ? <p data-empty="">Nothing yet</p> : undefined
          }
        >
          <TableHeader>
            <tr>
              <TableHead>Letter</TableHead>
            </tr>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row}>
                <TableCell cellSlot="title">{row}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    }
    await render(<List rows={["a", "b"]} />);
    assert.equal(
      body.querySelectorAll("tr").length,
      3,
      "a header row and one row per item",
    );
    await render(<List rows={[]} />);
    assert.equal(
      body.querySelector("table"),
      null,
      "an empty table draws no table, header included",
    );
    assert.ok(body.querySelector("[data-empty]"), "the empty state shows");
  },

  async tableEmptyToRowsResizeObserver() {
    const { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } =
      await import("../src/ui/kit/Table");
    const observed: Element[] = [];
    let disconnected = 0;
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "ResizeObserver",
    );
    class TrackingResizeObserver {
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {
        disconnected += 1;
      }
    }
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: TrackingResizeObserver,
    });
    try {
      function List({ rows }: { rows: string[] }) {
        return (
          <Table
            aria-label="Letters"
            empty={
              rows.length === 0 ? <p data-empty="">Nothing yet</p> : undefined
            }
          >
            <TableHeader>
              <tr>
                <TableHead fixed="start">Letter</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row}>
                  <TableCell cellSlot="title" fixed="start">
                    {row}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        );
      }
      await render(<List rows={[]} />);
      assert.equal(observed.length, 0, "empty table observes nothing");
      await render(<List rows={["a"]} />);
      assert.equal(
        observed.some((el) => el.tagName === "TABLE"),
        true,
        "transitioning empty -> rows attaches ResizeObserver to the table",
      );
      assert.equal(
        observed.some((el) => el.classList.contains("ui-table-content")),
        true,
        "transitioning empty -> rows attaches ResizeObserver to the scroll container",
      );
      await render(<List rows={[]} />);
      assert.ok(
        disconnected >= 1,
        "returning to empty disconnects the ResizeObserver",
      );
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "ResizeObserver", originalDescriptor);
      }
    }
  },

  async form() {
    const { Form } = await import("../src/ui/kit/Form");
    const { Input } = await import("../src/ui/kit/Input");
    await render(
      <Form errors={{ email: "Already taken" }} onSubmit={() => {}}>
        <Form.Field label="Name" name="name" hint="Shown in reports">
          <Input />
        </Form.Field>
        <Form.Field label="Email" name="email">
          <Input />
        </Form.Field>
      </Form>,
    );
    const errorOf = (label: string) => {
      const owner = Array.from(body.querySelectorAll("label")).find(
        (element) => element.textContent === label,
      );
      const control = owner && browser.document.getElementById(owner.htmlFor);
      assert.ok(control, `a control is labelled ${label}`);
      const described = control.getAttribute("aria-describedby");
      if (!described) return null;
      return described
        .split(" ")
        .map((id) => browser.document.getElementById(id)?.textContent ?? "")
        .join("");
    };
    assert.equal(errorOf("Email"), "Already taken");
    assert.equal(
      errorOf("Name"),
      "Shown in reports",
      "hint describes its field without adding an error",
    );
  },

  async formGroup() {
    const { Form } = await import("../src/ui/kit/Form");
    const { Input } = await import("../src/ui/kit/Input");
    await render(
      <Form onSubmit={() => {}}>
        <Form.Group
          title="Advanced"
          description="Seldom needed"
          extra={<button type="button">Restore</button>}
          collapsible
        >
          <Form.Field label="Seed" name="seed">
            <Input />
          </Form.Field>
        </Form.Group>
      </Form>,
    );
    const trigger = body.querySelector("[aria-expanded]");
    assert.ok(trigger, "the heading is the trigger");
    const group = body.querySelector("fieldset");
    const titled = group?.getAttribute("aria-labelledby");
    assert.equal(
      titled && browser.document.getElementById(titled)?.textContent,
      "Advanced",
      "the group is named by its title alone",
    );
    const shows = (text: string) => body.textContent?.includes(text) ?? false;
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(!shows("Seed"), "a collapsible group starts closed");
    assert.ok(!shows("Restore"), "a closed group hides its command");
    await press(trigger);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.ok(shows("Seed") && shows("Seldom needed"), "opening shows it");
    assert.ok(shows("Restore"), "an open group shows its command");
    await press(trigger);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    await waitFor(() => !shows("Seed"), "closing folds the fields away");
    assert.ok(!shows("Restore"), "closing hides the command");
  },

  async checkboxGroup() {
    const { CheckboxGroup } = await import("../src/ui/kit/Checkbox");
    const changes: string[][] = [];
    await render(
      <CheckboxGroup
        value={["a", "b"]}
        options={[
          { label: "Alpha", value: "a", disabled: true },
          { label: "Beta", value: "b" },
        ]}
        onChange={(next) => changes.push(next)}
      />,
    );
    const [alpha, beta] = byRole("checkbox");
    assert.ok(alpha?.hasAttribute("data-disabled"), "an option can be held");
    assert.ok(!beta?.hasAttribute("data-disabled"), "the others stay free");
    const pressText = (text: string) =>
      press(
        Array.from(body.querySelectorAll("label span")).find(
          (element) => element.textContent === text,
        ),
      );
    await pressText("Alpha");
    assert.deepEqual(changes, [], "a held option does not change");
    await pressText("Beta");
    assert.deepEqual(changes, [["a"]], "a free option changes");
  },

  async actionIcon() {
    const { ActionIcon } = await import("../src/ui/kit/ActionIcon");
    const { Hash, Lock, Trash2 } = await import("lucide-react");
    await render(
      <>
        <ActionIcon icon={Hash} title="Numbers" pressed />
        <ActionIcon icon={Lock} title="Lock editing" />
        <ActionIcon icon={Trash2} title="Delete item" danger />
      </>,
    );
    const named = (label: string) =>
      body.querySelector(`button[aria-label="${label}"]`);
    const numbers = named("Numbers");
    assert.equal(
      numbers?.getAttribute("aria-pressed"),
      "true",
      "a pressed toggle says so",
    );
    assert.ok(
      !named("Lock editing")?.hasAttribute("aria-pressed"),
      "a command is no toggle",
    );
    assert.equal(
      named("Lock editing")?.querySelector("svg")?.getAttribute("width"),
      "16",
      "default action icon uses middle 16px glyph",
    );
    const dangerButton = named("Delete item");
    assert.ok(
      dangerButton?.classList.contains("ui-action-icon-danger") &&
        !dangerButton?.classList.contains("ui-button-danger"),
      "danger action icon stays calm at rest and highlights only on interaction",
    );
    await render(<ActionIcon icon={Hash} title="Numbers" pressed={false} />);
    assert.equal(
      named("Numbers")?.getAttribute("aria-pressed"),
      "false",
      "a toggle let go keeps its name and says it is off",
    );
  },

  async sidePanelSection() {
    const { SidePanelSection } = await import("../src/ui/kit/SidePanel");
    await render(
      <SidePanelSection title="Details" badge="2" collapsible>
        <p>Hidden details</p>
      </SidePanelSection>,
    );
    const trigger = body.querySelector("[aria-expanded]");
    assert.ok(trigger, "collapsible side panel section renders a trigger");
    assert.equal(
      trigger.parentElement?.tagName,
      "H2",
      "the trigger sits in a heading, like a fixed section title",
    );
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(
      !body.textContent?.includes("Hidden details"),
      "collapsed section hides its body",
    );
    await press(trigger);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.ok(
      body.textContent?.includes("Hidden details"),
      "opening reveals the section body",
    );
    await press(trigger);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    await waitFor(
      () => !body.textContent?.includes("Hidden details"),
      "closing folds the section body away",
    );
  },

  async sidePanelView() {
    const { SidePanel, SidePanelSection } =
      await import("../src/ui/kit/SidePanel");
    const backs: string[] = [];
    function Panel({ viewing }: { viewing: boolean }) {
      const [draft, setDraft] = useState("kept");
      return (
        <SidePanel
          open
          title="Info"
          view={
            viewing
              ? {
                  title: "History",
                  onBack: () => backs.push("back"),
                  content: <p data-view="">Revisions</p>,
                }
              : null
          }
          onClose={() => {}}
        >
          <SidePanelSection title="Tags">
            <input
              data-draft=""
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
          </SidePanelSection>
        </SidePanel>
      );
    }
    await render(<Panel viewing={false} />);
    assert.equal(
      body.querySelector("[data-view]"),
      null,
      "no view, no view body",
    );
    await render(<Panel viewing />);
    const heading = Array.from(body.querySelectorAll("h2")).find(
      (element) => element.textContent === "History",
    );
    assert.ok(heading, "the view names itself in the panel header");
    assert.ok(body.querySelector("[data-view]"), "the view body shows");
    const sections = body.querySelector("[data-draft]")?.closest("[hidden]");
    assert.ok(sections, "the sections stay mounted but hidden under the view");
    await press(body.querySelector('button[aria-label="Back"]'));
    assert.deepEqual(backs, ["back"], "Back leaves the view");
    await render(<Panel viewing={false} />);
    assert.equal(
      body.querySelector("[data-draft]")?.closest("[hidden]"),
      null,
      "leaving the view shows the sections again",
    );
    assert.equal(
      (body.querySelector("[data-draft]") as unknown as HTMLInputElement | null)
        ?.value,
      "kept",
      "section state survives the round trip",
    );
  },

  async dropZone() {
    const { DropZone } = await import("../src/ui/kit/DropZone");
    const { Upload } = await import("lucide-react");
    function Zone({ disabled }: { disabled: boolean }) {
      return (
        <DropZone
          accept="image/*"
          description="Up to 40 MB each"
          disabled={disabled}
          icon={Upload}
          multiple
          selectText="Choose files"
          title="Drop photos"
          onFiles={() => {}}
        />
      );
    }
    await render(<Zone disabled={false} />);
    const input = body.querySelector(
      ".ui-drop-zone-input",
    ) as unknown as HTMLInputElement | null;
    assert.ok(input, "the zone keeps a file input");
    let opened = 0;
    input.click = () => {
      opened += 1;
    };
    const area = body.querySelector(".ui-drop-zone-description");
    await act(async () => (area as unknown as HTMLElement).click());
    assert.equal(
      opened,
      1,
      "clicking the area outside the button opens the chooser",
    );
    await press(button("Choose files"));
    assert.equal(opened, 2, "the button opens the chooser exactly once");
    await render(<Zone disabled />);
    await act(async () => (area as unknown as HTMLElement).click());
    assert.equal(opened, 2, "a disabled zone ignores clicks");
  },

  async checkboxRow() {
    const { Checkbox } = await import("../src/ui/kit/Checkbox");
    const changes: boolean[] = [];
    await render(
      <Checkbox block checked={false} onChange={(on) => changes.push(on)}>
        <span data-row-content="">
          <span>IMG_0001.jpg</span>
        </span>
      </Checkbox>,
    );
    const row = body.querySelector("label");
    assert.ok(row, "a block checkbox is one label row");
    const content = body.querySelector("[data-row-content]")?.parentElement;
    assert.equal(
      content?.tagName,
      "SPAN",
      "row content stays phrasing so the label holds valid HTML",
    );
    assert.equal(
      byRole("checkbox")[0]?.getAttribute("aria-labelledby"),
      content?.id,
      "the row content names the checkbox",
    );
    await press(body.querySelector("[data-row-content] span"));
    assert.deepEqual(
      changes,
      [true],
      "clicking anywhere on the row toggles it",
    );
  },

  async disclosure() {
    const { Disclosure } = await import("../src/ui/kit/Disclosure");
    await render(
      <Disclosure title="Parameters" description="As trained">
        <p>epochs 100</p>
      </Disclosure>,
    );
    const trigger = body.querySelector("[aria-expanded]");
    assert.ok(trigger, "the heading is the trigger");
    assert.equal(trigger.parentElement?.tagName, "H3");
    assert.equal(body.querySelector("fieldset"), null, "no fieldset semantics");
    assert.ok(!body.textContent?.includes("epochs 100"), "starts folded");
    await press(trigger);
    assert.ok(
      body.textContent?.includes("epochs 100") &&
        body.textContent.includes("As trained"),
      "opening shows the detail and its description",
    );
  },
};

const name = process.argv[2] ?? "";
if (name === "all") {
  for (const [scenarioName, run] of Object.entries(scenarios)) {
    await run();
    // Unmount tree and clear any portals left outside the root mount before the next scenario.
    await render(null);
    const mount = body.firstElementChild;
    while (body.childElementCount > 1) {
      const last = body.lastElementChild;
      if (last && last !== mount) last.remove();
    }
    console.log(`kit ${scenarioName} behaves`);
  }
  await unmount();
  console.log("kit all behaves");
} else {
  const scenario = scenarios[name];
  assert.ok(scenario, `unknown scenario ${name}`);
  await scenario();
  await unmount();
  console.log(`kit ${name} behaves`);
}
process.exit(0);
