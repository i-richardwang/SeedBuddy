import { useRouter } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";

import { errorMessage } from "../errors";
import { toast } from "../kit/Toast";

type ActionResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

interface ActionError {
  title: string;
  description: string;
}

export interface ActionSuccess<T> {
  /** Runs after work succeeds and before route invalidation, while busy is still true. */
  onSuccess?: (value: T) => void | Promise<void>;
  invalidate?: false;
}

interface AsyncActionOptions {
  /** Report failures via `error` state instead of emitting a global toast. */
  report?: "toast" | "inline";
}

export function useAsyncAction(config: AsyncActionOptions = {}) {
  const report = config.report ?? "toast";
  const router = useRouter();
  const inFlightRef = useRef(0);
  const seqRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const clearError = useCallback(() => {
    seqRef.current += 1;
    setError(null);
  }, []);
  const run = useCallback(
    async <T>(
      work: () => Promise<T>,
      failure: string,
      options: ActionSuccess<T> = {},
    ): Promise<ActionResult<T>> => {
      const seq = ++seqRef.current;
      inFlightRef.current += 1;
      setBusy(true);
      setError(null);
      try {
        let value: T;
        try {
          value = await work();
        } catch (cause) {
          const reported = { title: failure, description: errorMessage(cause) };
          if (report === "inline") {
            if (seqRef.current === seq) setError(reported);
          } else {
            toast.error(reported);
          }
          return { ok: false, error: cause };
        }
        try {
          await options.onSuccess?.(value);
        } catch (cause) {
          console.error(cause);
        }
        if (options.invalidate !== false) {
          try {
            await router.invalidate();
          } catch (cause) {
            console.error(cause);
          }
        }
        return { ok: true, value };
      } finally {
        inFlightRef.current -= 1;
        if (inFlightRef.current === 0) setBusy(false);
      }
    },
    [report, router],
  );
  return { busy, error, clearError, run };
}

export type AsyncAction = ReturnType<typeof useAsyncAction>;
