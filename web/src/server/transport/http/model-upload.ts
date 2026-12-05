import { MAX_MODEL_WEIGHTS_BYTES } from "../../../domain/models/transfer";
import { classifyAgentFailure } from "../../agent/public";
import { uploadModelWeights } from "../../models/public";
import { agentFailureResponse } from "./agent";
import { scopedRequest } from "./scoped-request";
import { exactLengthBody } from "./upload-body";

export async function serveModelWeightsUpload(
  uploadId: string,
  request: Request,
): Promise<Response> {
  return scopedRequest(request, ["models"], async () => {
    try {
      const bytes = await exactLengthBody(request, MAX_MODEL_WEIGHTS_BYTES);
      if (bytes instanceof Response) return bytes;
      await uploadModelWeights(uploadId, bytes);
      return Response.json({ uploadId });
    } catch (error) {
      const { code, message } = classifyAgentFailure(
        error,
        "Upload model weights",
      );
      return agentFailureResponse(code, message);
    }
  });
}
