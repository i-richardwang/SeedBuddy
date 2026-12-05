import { useState, useSyncExternalStore } from "react";

// Keep an explicit user choice across image navigations.
let locked: boolean | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function setEditLocked(next: boolean) {
  if (next === locked) return;
  locked = next;
  for (const listener of listeners) listener();
}

export function useEditLocked(persist: boolean) {
  const [local, setLocal] = useState(false);
  const preferred = useSyncExternalStore(
    subscribe,
    () => locked ?? true,
    () => true,
  );
  return [
    persist ? preferred : local,
    persist ? setEditLocked : setLocal,
  ] as const;
}
