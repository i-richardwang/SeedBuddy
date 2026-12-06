import { MAX_IMAGE_BYTES } from "../../../domain/images/canonical";
import { ImageSourceInvalidError } from "../../../domain/images/errors";
import { imageDigestSchema } from "../../../domain/images/schema";
import { storeCanonicalImage, storeImage } from "../../images/public";
import { httpFailure } from "./failure";
import { scopedRequest } from "./scoped-request";
import { exactLengthBody } from "./upload-body";

async function receiveImage(
  request: Request,
  store: (bytes: Uint8Array) => Promise<{ digest: string }>,
): Promise<Response> {
  const body = await exactLengthBody(request, MAX_IMAGE_BYTES);
  if (body instanceof Response) return body;
  try {
    const { digest } = await store(body);
    return Response.json({ digest });
  } catch (error) {
    if (error instanceof ImageSourceInvalidError)
      return httpFailure(error.message, 400);
    console.error("Store image failed", error);
    return httpFailure("Could not store image", 500);
  }
}

export function serveImageUpload(request: Request) {
  return scopedRequest(request, ["experiments", "models"], () =>
    handleImageUpload(request),
  );
}

export function handleImageUpload(request: Request): Promise<Response> {
  return receiveImage(request, storeImage);
}

export async function handleCanonicalImageUpload(
  digest: unknown,
  request: Request,
): Promise<Response> {
  const parsed = imageDigestSchema.safeParse(digest);
  if (!parsed.success) return httpFailure("Not an image digest", 400);
  return receiveImage(request, (bytes) =>
    storeCanonicalImage(parsed.data, bytes),
  );
}
