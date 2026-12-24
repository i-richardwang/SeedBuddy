/** FIFO admission; a completed or failed operation releases its slot. */
export function createWorkGate(limit: number) {
  if (!Number.isInteger(limit) || limit < 1)
    throw new RangeError("Work concurrency must be a positive integer");
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      if (active < limit) {
        active++;
        resolve();
      } else waiting.push(resolve);
    });
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** Share work in progress, without retaining results or failed promises. */
export function createSingleFlight<T>() {
  const pending = new Map<string, Promise<T>>();
  return function run(key: string, work: () => Promise<T>): Promise<T> {
    const existing = pending.get(key);
    if (existing) return existing;
    const result = Promise.resolve()
      .then(work)
      .finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}

/**
 * Runs `pass` one at a time. A call made meanwhile, or a pass that answers there is more to do,
 * runs it once more. A failed pass is reported and waits for the next call.
 */
export function createDrain(
  pass: () => Promise<boolean>,
  report: (error: unknown) => void,
) {
  let draining = false;
  let requested = false;
  async function drain(): Promise<void> {
    draining = true;
    try {
      do {
        requested = false;
        if (await pass()) requested = true;
      } while (requested);
    } catch (error) {
      report(error);
    } finally {
      draining = false;
    }
  }
  return function kick(): void {
    requested = true;
    if (!draining) void drain();
  };
}
