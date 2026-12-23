import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

/**
 * Polls `probe` while visible and reloads the route only when its answer differs from `current`,
 * which the loader took the same way.
 */
export function useRefreshOnChange<T extends string | number | boolean | null>(
  probe: () => Promise<T>,
  current: T,
  intervalMs: number,
  enabled = true,
): void {
  const router = useRouter();
  const read = useEffectEvent(probe);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let asking = false;
    const visible = () =>
      document.visibilityState === "visible" && !router.state.isLoading;
    const ask = async () => {
      if (asking || !visible()) return;
      asking = true;
      let answer: T;
      try {
        answer = await read();
      } catch {
        return;
      } finally {
        asking = false;
      }
      if (active && visible() && answer !== current) void router.invalidate();
    };
    const timer = window.setInterval(() => void ask(), intervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [current, enabled, intervalMs, router]);
}

const RETURN_INTERVAL_MS = 5 * 60 * 1000;

export function useRefreshOnReturn(): void {
  const router = useRouter();
  useEffect(() => {
    let leftAt: number | null = null;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        leftAt = Date.now();
        return;
      }
      if (leftAt !== null && Date.now() - leftAt >= RETURN_INTERVAL_MS) {
        void router.invalidate();
      }
      leftAt = null;
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [router]);
}
