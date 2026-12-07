import assert from "node:assert/strict";

import type { Element as DomElement } from "happy-dom";
import { act } from "react";

import { body, browser, byRole, press, render, unmount, waitFor } from "./dom";

const mode = process.argv[2] ?? "";
assert.ok(mode === "desktop" || mode === "mobile", `unknown mode ${mode}`);

if (mode === "mobile") {
  // Phones resolve `useIsMobile` from the layout token; stand in for the stylesheet and a narrow window.
  browser.document.documentElement.style.setProperty(
    "--breakpoint-mobile",
    "30rem",
  );
  Object.defineProperty(browser, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("30rem"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

const { ArrowLeftRight, ClipboardPen, Divide } = await import("lucide-react");
const { SelectionBar } = await import("../src/ui/SelectionBar");

const ran: string[] = [];
const bar = (count: number) => (
  <SelectionBar
    label="Selected units"
    count={count}
    countLabel={`Selected (${count})`}
    onClear={() => ran.push("clear")}
    actions={[
      {
        key: "record",
        icon: ClipboardPen,
        label: "Record event",
        disabledReason: "Record a day first",
        onClick: () => ran.push("record"),
      },
      {
        key: "baseline",
        icon: Divide,
        label: "Set baseline",
        disabled: true,
        disabledReason: "Needs two days",
        onClick: () => ran.push("baseline"),
      },
      {
        key: "split",
        icon: ArrowLeftRight,
        label: "Split",
        disabled: true,
        disabledReason: "Split is fixed",
        menu: [{ key: "train", label: "Train", onClick: () => ran.push("x") }],
      },
    ]}
  />
);

const named = (label: string) =>
  body.querySelector(`button[aria-label="${label}"]`) ??
  Array.from(body.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === label,
  );
const tooltipText = () =>
  body.querySelector(".ui-tooltip-popup")?.textContent ?? null;
async function hover(element: DomElement | null | undefined) {
  assert.ok(element, "the element to hover exists");
  await act(async () => {
    for (const type of ["pointerenter", "pointerover", "pointermove"])
      element.dispatchEvent(
        new browser.PointerEvent(type, { bubbles: true, pointerType: "mouse" }),
      );
    for (const type of ["mouseenter", "mouseover", "mousemove"])
      element.dispatchEvent(new browser.MouseEvent(type, { bubbles: true }));
  });
}
const heldByTooltip = (label: string) =>
  named(label)?.closest(".ui-tooltip-disabled-trigger") != null;

await render(bar(0));
assert.equal(byRole("toolbar").length, 0, "no selection, no bar");
assert.ok(
  body.querySelector(".sticky"),
  "the zero-height slot stays in the flow, so the first selection never shifts the page",
);

await render(bar(2));
assert.equal(byRole("toolbar").length, 1, "a selection shows the bar");
assert.ok(
  body.textContent?.includes("Selected (2)"),
  "the bar counts the selection",
);
for (const button of body.querySelectorAll("button")) {
  assert.equal(
    button.getAttribute("type"),
    "button",
    "toolbar actions keep type=button so they never submit an enclosing form",
  );
}
const seenIds = new Set<string>();
for (const element of body.querySelectorAll("[id]")) {
  const id = element.getAttribute("id");
  assert.ok(id && !seenIds.has(id), `duplicate DOM id "${id}"`);
  seenIds.add(id);
}

if (mode === "desktop") {
  assert.equal(
    named("Record event")?.textContent,
    "Record event",
    "wide screens label each action",
  );
  assert.ok(
    !heldByTooltip("Record event"),
    "an enabled labelled action carries no tooltip, even with a reason on file",
  );
  assert.ok(
    heldByTooltip("Set baseline"),
    "a disabled action explains itself in a tooltip",
  );
  assert.ok(
    named("Split")?.hasAttribute("disabled") ||
      named("Split")?.getAttribute("aria-disabled") === "true",
    "a disabled menu action cannot open",
  );
  assert.ok(heldByTooltip("Split"), "a disabled menu action explains itself");
  await hover(named("Split")?.closest(".ui-tooltip-disabled-trigger"));
  await waitFor(
    () => tooltipText() === "Split is fixed",
    "hovering a disabled menu action shows why",
  );
  await hover(named("Set baseline")?.closest(".ui-tooltip-disabled-trigger"));
  await waitFor(
    () => tooltipText() === "Needs two days",
    "hovering a disabled action shows why",
  );
  await press(named("Set baseline"));
  assert.deepEqual(ran, [], "a disabled action does not run");
  await press(named("Record event"));
  assert.deepEqual(ran, ["record"], "an enabled action runs");
} else {
  for (const label of ["Record event", "Set baseline", "Split"]) {
    const control = body.querySelector(`button[aria-label="${label}"]`);
    assert.ok(control, `${label} keeps its name on a phone`);
    assert.equal(
      control.textContent,
      "",
      `${label} shows only its icon on a phone`,
    );
  }
  await hover(
    body
      .querySelector('button[aria-label="Set baseline"]')
      ?.closest(".ui-tooltip-disabled-trigger"),
  );
  await waitFor(
    () => tooltipText() === "Needs two days",
    "a disabled icon-only action tells why instead of its name",
  );
  await press(body.querySelector('button[aria-label="Record event"]'));
  assert.deepEqual(ran, ["record"], "an icon-only action runs");
}

await press(
  await waitFor(
    () => body.querySelector('button[aria-label="Clear selection"]'),
    "the bar offers to clear",
  ),
);
assert.equal(ran.at(-1), "clear", "clearing reaches the owner");

await unmount();
console.log(`selection bar ${mode} behaves`);
process.exit(0);
