import type { DishState } from "../images/coverage";
import type { InboxPhotoInput } from "./schema";

export interface InboxProgress {
  photos: number;
  /** Digests of the photos whose dish is still being looked for, in order. */
  waiting: string[];
}

export interface InboxPhoto extends InboxPhotoInput {
  width: number;
  height: number;
  addedAt: string;
  bytes: number;
  dishStatus: DishState["status"];
}
