import { createServerFn } from "@tanstack/react-start";

import {
  changesetRevertSchema,
  clearSuggestionsAdoptionSchema,
  reviewRunCancellationSchema,
  scanRejectionSchema,
  suggestionDecisionSchema,
} from "../domain/annotation/requests";
import { cancelAnnotationRun } from "../server/annotation-runs/public";
import {
  adoptClearSuggestions,
  decideImageSuggestions,
  rejectImageScan,
  revertChangeset as revertBatch,
} from "../server/annotations/public";
import { syncReviewedSamples } from "../server/corpus/public";
import { signedIn } from "./access";

export const cancelReviewRun = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(reviewRunCancellationSchema)
  .handler(async ({ data }) => {
    await cancelAnnotationRun(data.ref, data.runId);
  });

export const revertChangeset = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(changesetRevertSchema)
  .handler(async ({ data, context }) => revertBatch(data.id, context.user.id));

export const updateImageSuggestions = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(suggestionDecisionSchema)
  .handler(async ({ data, context }) => {
    const decided = await decideImageSuggestions(
      data.ref,
      context.user.id,
      data,
    );
    await syncReviewedSamples(data.ref.modelId);
    return decided;
  });

export const rejectScan = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(scanRejectionSchema)
  .handler(async ({ data, context }) =>
    rejectImageScan(
      data.ref,
      data.changesetId,
      data.expectedRevisionId,
      context.user.id,
    ),
  );

export const acceptClearSuggestions = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(clearSuggestionsAdoptionSchema)
  .handler(async ({ data, context }) => {
    const adopted = await adoptClearSuggestions(data.modelId, context.user.id);
    await syncReviewedSamples(data.modelId);
    return adopted;
  });
