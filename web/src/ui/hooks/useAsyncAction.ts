import { useRouter } from "@tanstack/react-router";
import { useCallback, useState } from "react";

import { errorMessage } from "../errors";
import { toast } from "../kit/Toast";

type ActionResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

export interface ActionError {
  title: string;
  description: string;
}

export interface ActionSuccess<T> {
  /** Runs after work succeeds and before route invalidation, while busy is still true. */
  onSuccess?: (value: T) => void | Promise<void>;
  invalidate?: false;
}

export interface AsyncActionOptions {
  /** Report failures via `error` state instead of emitting a global toast. */
  report?: "toast" | "inline";
}

export function useAsyncAction(config: AsyncActionOptions = {}) {
  const report = config.report ?? "toast";
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const clearError = useCallback(() => setError(null), []);
  const run = useCallback(
    async <T>(
      work: () => Promise<T>,
      failure: string,
      options: ActionSuccess<T> = {},
    ): Promise<ActionResult<T>> => {
      setBusy(true);
      setError(null);
      try {
        const value = await work();
        await options.onSuccess?.(value);
        if (options.invalidate !== false) await router.invalidate();
        return { ok: true, value };
      } catch (cause) {
        const reported = { title: failure, description: errorMessage(cause) };
        if (report === "inline") {
          setError(reported);
        } else {
          toast.error(reported);
        }
        return { ok: false, error: cause };
      } finally {
        setBusy(false);
      }
    },
    [report, router],
  );
  return { busy, error, clearError, run };
}

export type AsyncAction = ReturnType<typeof useAsyncAction>;
