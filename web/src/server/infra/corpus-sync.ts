import { afterCommit, type Executor } from "./db/client";

let follow: (() => void) | undefined;

/**
 * Notes a write after which a model's samples may be out of step with its sources, or a dish on
 * both sides of its split. It takes no lock and reaches this process only, after the commit; the
 * maintenance process looks for the rest.
 */
export function corpusSyncChanged(db: Executor): void {
  afterCommit(db, () => follow?.());
}

export function followCorpusSync(run: () => void): void {
  follow = run;
}
