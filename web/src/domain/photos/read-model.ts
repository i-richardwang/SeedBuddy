import type { InboxPhotoInput } from "./schema";

export interface InboxPhoto extends InboxPhotoInput {
  width: number;
  height: number;
  addedAt: string;
  bytes: number;
  dish: boolean;
}
