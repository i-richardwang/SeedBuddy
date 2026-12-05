import { MAX_IMAGE_BYTES } from "../../../domain/images/canonical";
import { ImageSourceInvalidError } from "../../../domain/images/errors";
import { imageDigestSchema } from "../../../domain/images/schema";
import { storeCanonicalImage, storeImage } from "../../images/public";
import { httpFailure } from "./failure";
import { scopedRequest } from "./scoped-request";
import { exactLengthBody } from "./upload-body";

async function storing(
  store: () => Promise<{ digest: string }>,
  refuse: (error: unknown) => Response,
): Promise<Response> {
  try {
    const stored = await store();
    return Response.json({ digest: stored.digest });
  } catch (error) {
    return refuse(error);
  }
}

export function serveImageUpload(request: Request) {
  return scopedRequest(request, ["experiments", "models"], () =>
    handleImageUpload(request),
  );
}

export async function handleImageUpload(request: Request): Promise<Response> {
  const body = await exactLengthBody(request, MAX_IMAGE_BYTES);
  if (body instanceof Response) return body;
  return storing(
    () => storeImage(body),
    (error) => {
      if (error instanceof ImageSourceInvalidError)
        return httpFailure(error.message, 400);
      console.error("Store image failed", error);
      return httpFailure("Could not store image", 500);
    },
  );
}

export async function handleCanonicalImageUpload(
  digest: unknown,
  request: Request,
): Promise<Response> {
  const parsed = imageDigestSchema.safeParse(digest);
  if (!parsed.success) return httpFailure("Not an image digest", 400);
  const body = await exactLengthBody(request, MAX_IMAGE_BYTES);
  if (body instanceof Response) return body;
  return storing(
    () => storeCanonicalImage(parsed.data, body),
    (error) => {
      if (error instanceof ImageSourceInvalidError)
        return httpFailure(error.message, 400);
      console.error("Store image failed", error);
      return httpFailure("Could not store image", 500);
    },
  );
}
