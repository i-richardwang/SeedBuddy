import { z } from "zod";

import { imageDigestSchema, imageFilenameSchema } from "../images/schema";

export const inboxPhotoSchema = z.strictObject({
  digest: imageDigestSchema,
  filename: imageFilenameSchema,
});
export type InboxPhotoInput = z.infer<typeof inboxPhotoSchema>;

export const inboxSelectionSchema = z.strictObject({
  digests: z.array(imageDigestSchema).min(1),
});
