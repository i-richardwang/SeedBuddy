import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { experimentCommands } from "../domain/experiments/commands";
import { treatmentEvidenceRequestSchema } from "../domain/experiments/evidence";
import { placedPhotosRequestSchema } from "../domain/experiments/photos";
import { experimentPageRequestSchema } from "../domain/experiments/read-model";
import {
  releaseComparisonRequestSchema,
  releaseRefSchema,
} from "../domain/experiments/releases";
import {
  experimentRefSchema,
  manualEntryRequestSchema,
  observationImageRefSchema,
  observationImageRemovalSchema,
  photoSlotsRequestSchema,
  unitRequestSchema,
} from "../domain/experiments/schema";
import {
  addReplicates,
  addTreatment,
  archiveExperiment as archiveExperimentService,
  assignObservationImages,
  createExperiment as createExperimentService,
  deleteCultureEvent,
  deleteExperiment,
  deleteObservation,
  deleteTreatment,
  deleteUnit,
  moveUnits,
  publishRelease,
  recordCultureEvents,
  recordManualReadings,
  recordObservation,
  retryObservationImageAnalysis,
  setExperimentVersionPin as setExperimentVersionPinService,
  setUnitBaselines,
  setUnitInitialCounts,
  unarchiveExperiment as unarchiveExperimentService,
  unassignObservationImage,
  updateExperiment as updateExperimentService,
  updateObservation as updateObservationService,
  updateTreatment as updateTreatmentService,
  updateUnit as updateUnitService,
} from "../server/experiments/public";
import {
  experimentArchiveGaps,
  experimentPage,
  experimentProgressDetail,
  experimentReleases,
  findExperimentNames,
  findPlacedPhotos,
  listExperimentOverviews,
  manualEntryDetail,
  observationImageStamp,
  photoSlotsDetail,
  releaseSummaryDetail,
  resultComparison,
  treatmentEvidence,
  unitWorkbench,
} from "../server/queries/public";
import { signedIn } from "./access";

export const getExperiments = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(() => listExperimentOverviews());

export const getExperimentNames = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(() => findExperimentNames());

export const getExperimentPage = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(experimentPageRequestSchema)
  .handler(({ data }) => experimentPage(data.experiment, data.view));

export const getExperimentProgress = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(experimentRefSchema)
  .handler(({ data }) => experimentProgressDetail(data.experiment));

export const getExperimentArchiveGaps = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(experimentRefSchema)
  .handler(({ data }) => experimentArchiveGaps(data.experiment));

export const getTreatmentEvidence = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(treatmentEvidenceRequestSchema)
  .handler(({ data }) => treatmentEvidence(data));

export const getExperimentReleases = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(experimentRefSchema)
  .handler(({ data }) => experimentReleases(data.experiment));

export const getReleaseSummary = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(releaseRefSchema)
  .handler(({ data }) => releaseSummaryDetail(data));

export const getReleaseComparison = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(releaseComparisonRequestSchema)
  .handler(({ data }) => resultComparison(data));

export const createExperimentRelease = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.createRelease.input)
  .handler(({ data, context }) =>
    publishRelease(data, undefined, context.user.id),
  );

export const getObservationImageStamp = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(observationImageRefSchema)
  .handler(({ data }) => observationImageStamp(data));

export const getPhotoSlots = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(photoSlotsRequestSchema)
  .handler(({ data }) => photoSlotsDetail(data));

export const getManualEntry = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(manualEntryRequestSchema)
  .handler(({ data }) => manualEntryDetail(data));

/** Read-only; uses POST because digest lists can exceed URL length limits. */
export const getPlacedPhotos = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(placedPhotosRequestSchema)
  .handler(({ data }) => findPlacedPhotos(data.experiment, data.digests));

export const createExperiment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.create.input)
  .handler(({ data }) => createExperimentService(data));

export const updateExperiment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.update.input)
  .handler(({ data }) => updateExperimentService(data));

export const removeExperiment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.delete.input)
  .handler(({ data }) => deleteExperiment(data));

export const createTreatment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.createTreatment.input)
  .handler(({ data }) => addTreatment(data));

export const updateTreatment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.updateTreatment.input)
  .handler(({ data }) => updateTreatmentService(data));

export const removeTreatment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.deleteTreatment.input)
  .handler(({ data }) => deleteTreatment(data));

export const createReplicates = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.addReplicates.input)
  .handler(({ data }) => addReplicates(data));

export const getUnitDetail = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(
    unitRequestSchema.extend({ queue: z.literal("pending").optional() }),
  )
  .handler(({ data: { observation, treatment, queue, ...ref } }) =>
    unitWorkbench(ref, { observation, treatment, queue }),
  );

export const updateUnit = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.updateUnit.input)
  .handler(({ data }) => updateUnitService(data));

export const updateUnitsTreatment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.moveUnits.input)
  .handler(({ data }) => moveUnits(data));

export const updateUnitBaselines = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.setUnitBaselines.input)
  .handler(({ data }) => setUnitBaselines(data));

export const updateUnitInitialCounts = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.setUnitInitialCounts.input)
  .handler(({ data }) => setUnitInitialCounts(data));

export const removeUnit = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.deleteUnit.input)
  .handler(({ data }) => deleteUnit(data));

export const createCultureEvents = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.recordCultureEvents.input)
  .handler(async ({ data, context }) =>
    recordCultureEvents(data, undefined, context.user.id),
  );

export const removeCultureEvent = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.deleteCultureEvent.input)
  .handler(({ data }) => deleteCultureEvent(data));

export const createObservation = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.createObservation.input)
  .handler(async ({ data, context }) =>
    recordObservation(data, undefined, context.user.id),
  );

export const updateObservation = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.updateObservation.input)
  .handler(({ data }) => updateObservationService(data));

export const removeObservation = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.deleteObservation.input)
  .handler(({ data }) => deleteObservation(data));

export const updateManualReadings = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.enterManualReadings.input)
  .handler(async ({ data, context }) =>
    recordManualReadings(data, undefined, context.user.id),
  );

export const updateObservationImages = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.assignImages.input)
  .handler(async ({ data, context }) =>
    assignObservationImages(data, undefined, context.user.id),
  );

export const removeObservationImage = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(observationImageRemovalSchema)
  .handler(async ({ data, context }) =>
    unassignObservationImage(
      data,
      undefined,
      data.returnToInbox ? context.user.id : undefined,
    ),
  );

export const createImageAnalysisRetry = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.retryImageAnalysis.input)
  .handler(async ({ data }) => {
    await retryObservationImageAnalysis(data);
  });

export const archiveExperiment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.archive.input)
  .handler(({ data, context }) =>
    archiveExperimentService(data, undefined, context.user.id),
  );

export const unarchiveExperiment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.unarchive.input)
  .handler(({ data }) => unarchiveExperimentService(data));

export const setExperimentVersionPin = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(experimentCommands.setVersionPin.input)
  .handler(({ data }) => setExperimentVersionPinService(data));
