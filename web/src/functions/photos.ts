import { createServerFn } from "@tanstack/react-start";

import {
  inboxPhotoSchema,
  inboxSelectionSchema,
} from "../domain/photos/schema";
import {
  addInboxPhoto,
  inboxProgress,
  listInboxPhotos,
  removeInboxPhotos,
} from "../server/photos/public";
import { signedIn } from "./access";

export const getInboxPhotos = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => listInboxPhotos(context.user.id));
export const getInboxProgress = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(({ context }) => inboxProgress(context.user.id));

export const addPhoto = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(inboxPhotoSchema)
  .handler(async ({ data, context }) => addInboxPhoto(context.user.id, data));
export const removePhotos = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(inboxSelectionSchema)
  .handler(async ({ data, context }) =>
    removeInboxPhotos(context.user.id, data.digests),
  );
