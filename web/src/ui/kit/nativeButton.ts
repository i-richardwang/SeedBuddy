import { isValidElement, type ReactNode } from "react";

// Match kit button components by displayName to avoid circular imports with popup components; register new native-<button> wrappers here.
const NATIVE_BUTTON_COMPONENTS = new Set([
  "ActionIcon",
  "Button",
  "CloseButton",
]);

export function isNativeButtonElement(children: ReactNode): boolean {
  return isValidElement(children) && children.type === "button";
}

export function resolveNativeButton(children: ReactNode): boolean | undefined {
  if (!isValidElement(children)) return undefined;
  if (typeof children.type === "string") return children.type === "button";
  const component = children.type as { displayName?: string };
  return NATIVE_BUTTON_COMPONENTS.has(component.displayName ?? "");
}
