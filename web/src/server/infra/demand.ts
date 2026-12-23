import { afterCommit, type Executor } from "./db/client";

let revision = 0;

/**
 * Notes a write after which more images may need a detection, so the next idle claim looks for
 * them. The count moves only after the commit: a scan that has seen it has seen the write too.
 */
export function inferenceDemandChanged(db: Executor): void {
  afterCommit(db, () => {
    revision += 1;
  });
}

/** Counts the demand changes this process committed. Other processes' writes wait for a periodic scan. */
export function inferenceDemandRevision(): number {
  return revision;
}
