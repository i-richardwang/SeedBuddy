// Installs process-wide happy-dom globals on import; must load before React
// renders and run in an isolated process (see isolated.ts).
import assert from "node:assert/strict";

import { type Element as DomElement, Window } from "happy-dom";
import { act, type ReactNode } from "react";

export const browser = new Window({ url: "http://localhost" });
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "HTMLInputElement",
  "Image",
  "Element",
  "Node",
  "Event",
  "FocusEvent",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "scrollTo",
] as const) {
  const value =
    key === "window"
      ? browser
      : key === "scrollTo"
        ? browser.scrollTo.bind(browser)
        : browser[key];
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
// Disable partial Web Animations API and honor reduced motion so exit transitions finish immediately.
delete (browser.Element.prototype as { animate?: unknown }).animate;
const baseMatchMedia = browser.matchMedia.bind(browser);
browser.matchMedia = ((query: string) =>
  query === "(prefers-reduced-motion: reduce)"
    ? {
        matches: true,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      }
    : baseMatchMedia(query)) as typeof browser.matchMedia;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

// Load react-dom after installing DOM globals so React detects native input events.
const { createRoot } = await import("react-dom/client");

export const body = browser.document.body;
const mount = browser.document.createElement("div");
body.append(mount);
const root = createRoot(mount as unknown as HTMLElement);

export async function render(node: ReactNode) {
  await act(async () => root.render(node));
}

export async function unmount() {
  await act(async () => root.unmount());
  await browser.happyDOM.close();
}

export const byRole = (role: string) =>
  Array.from(body.querySelectorAll(`[role="${role}"]`));

export const button = (text: string) =>
  Array.from(body.querySelectorAll("button")).find(
    (element) => element.textContent === text,
  );

export async function press(element: DomElement | null | undefined) {
  assert.ok(element, "the element to press exists");
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      element.dispatchEvent(
        new browser.PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
    }
    (element as unknown as HTMLElement).click();
  });
}

/** Answers a file input as its chooser would. */
export async function chooseFiles(
  input: DomElement | null | undefined,
  files: readonly File[],
) {
  assert.ok(input, "the file input exists");
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new browser.Event("change", { bubbles: true }));
  });
}

export async function pressKey(key: string) {
  const target = browser.document.activeElement ?? browser.document;
  await act(async () => {
    target.dispatchEvent(
      new browser.KeyboardEvent("keydown", { key, bubbles: true }),
    );
  });
}

export async function waitFor<T>(
  probe: () => T | null | undefined | false,
  what: string,
  timeout = 2000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = probe();
    if (found) return found;
    assert.ok(Date.now() < deadline, `timed out waiting until ${what}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}
