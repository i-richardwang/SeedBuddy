import { useSyncExternalStore } from "react";

interface MediaQueryStore {
  matches: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

// Resolve queries lazily on first browser access so stylesheet custom properties are loaded.
function createMediaQueryStore(resolveQuery: () => string): MediaQueryStore {
  let list: MediaQueryList | undefined;
  const get = () => {
    if (list || typeof window === "undefined") return list;
    const query = resolveQuery();
    if (query) list = window.matchMedia(query);
    return list;
  };

  return {
    matches: () => get()?.matches ?? false,
    subscribe: (listener) => {
      const target = get();
      target?.addEventListener("change", listener);
      return () => target?.removeEventListener("change", listener);
    },
  };
}

export const prefersReducedMotion = createMediaQueryStore(
  () => "(prefers-reduced-motion: reduce)",
);

function belowBreakpoint(token: "--breakpoint-laptop" | "--breakpoint-mobile") {
  return createMediaQueryStore(() => {
    const width = getComputedStyle(document.documentElement)
      .getPropertyValue(token)
      .trim();
    return width ? `(width < ${width})` : "";
  });
}

const belowLaptop = belowBreakpoint("--breakpoint-laptop");
const belowMobile = belowBreakpoint("--breakpoint-mobile");

// Return false for the server snapshot to avoid hydration mismatches.
function useMediaQuery(store: MediaQueryStore) {
  return useSyncExternalStore(store.subscribe, store.matches, () => false);
}

export function useIsCompact() {
  return useMediaQuery(belowLaptop);
}

/** Matches the `max-mobile:` variant (phone widths). */
export function useIsMobile() {
  return useMediaQuery(belowMobile);
}
