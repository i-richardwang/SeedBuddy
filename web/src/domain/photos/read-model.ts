import type { DishState } from "../images/coverage";
import type { InboxPhotoInput } from "./schema";

export interface InboxProgress {
  photos: number;
  /** Photos whose dish is still being looked for. */
  waiting: number;
}

export interface InboxPhoto extends InboxPhotoInput {
  width: number;
  height: number;
  addedAt: string;
  bytes: number;
  dishStatus: DishState["status"];
}
