import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  cultureEventRefSchema,
  cultureEventsRequestSchema,
} from "../domain/experiments/culture-events";
import { placedPhotosRequestSchema } from "../domain/experiments/photos";
import { experimentPageRequestSchema } from "../domain/experiments/read-model";
import {
  experimentRefSchema,
  experimentRequestSchema,
  experimentUpdateSchema,
  experimentVersionPinSchema,
  manualEntryRequestSchema,
  manualReadingsRequestSchema,
  observationImageAssignmentSchema,
  observationImageRefSchema,
  observationRecordSchema,
  observationRefSchema,
  observationUpdateSchema,
  photoSlotsRequestSchema,
  reopenExperimentSchema,
  replicateRequestSchema,
  treatmentRefSchema,
  treatmentRequestSchema,
  treatmentUpdateSchema,
  unitBaselinesUpdateSchema,
  unitRefSchema,
  unitRequestSchema,
  unitsTreatmentUpdateSchema,
  unitUpdateSchema,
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
  recordCultureEvents,
  recordManualReadings,
  recordObservation,
  retryObservationImageAnalysis,
  setExperimentVersionPin as setExperimentVersionPinService,
  setUnitBaselines,
  unarchiveExperiment as unarchiveExperimentService,
  unassignObservationImage,
  updateExperiment as updateExperimentService,
  updateObservation as updateObservationService,
  updateTreatment as updateTreatmentService,
  updateUnit as updateUnitService,
} from "../server/experiments/public";
import {
  experimentPage,
  experimentProgressDetail,
  findExperimentNames,
  findPlacedPhotos,
  listExperimentOverviews,
  manualEntryDetail,
  photoSlotsDetail,
  unitWorkbench,
} from "../server/queries/public";
import { requireAccount } from "./access";

export const getExperiments = createServerFn({ method: "GET" }).handler(() =>
  listExperimentOverviews(),
);

export const getExperimentNames = createServerFn({ method: "GET" }).handler(
  () => findExperimentNames(),
);

export const getExperimentPage = createServerFn({ method: "GET" })
  .validator(experimentPageRequestSchema)
  .handler(({ data }) => experimentPage(data.experiment, data.view));

export const getExperimentProgress = createServerFn({ method: "GET" })
  .validator(experimentRefSchema)
  .handler(({ data }) => experimentProgressDetail(data.experiment));

export const getPhotoSlots = createServerFn({ method: "GET" })
  .validator(photoSlotsRequestSchema)
  .handler(({ data }) => photoSlotsDetail(data));

export const getManualEntry = createServerFn({ method: "GET" })
  .validator(manualEntryRequestSchema)
  .handler(({ data }) => manualEntryDetail(data));

/** Read-only; uses POST because digest lists can exceed URL length limits. */
export const getPlacedPhotos = createServerFn({ method: "POST" })
  .validator(placedPhotosRequestSchema)
  .handler(({ data }) => findPlacedPhotos(data.experiment, data.digests));

export const createExperiment = createServerFn({ method: "POST" })
  .validator(experimentRequestSchema)
  .handler(({ data }) => createExperimentService(data));

export const updateExperiment = createServerFn({ method: "POST" })
  .validator(experimentUpdateSchema)
  .handler(({ data }) => updateExperimentService(data));

export const removeExperiment = createServerFn({ method: "POST" })
  .validator(experimentRefSchema)
  .handler(({ data }) => deleteExperiment(data));

export const createTreatment = createServerFn({ method: "POST" })
  .validator(treatmentRequestSchema)
  .handler(({ data }) => addTreatment(data));

export const updateTreatment = createServerFn({ method: "POST" })
  .validator(treatmentUpdateSchema)
  .handler(({ data }) => updateTreatmentService(data));

export const removeTreatment = createServerFn({ method: "POST" })
  .validator(treatmentRefSchema)
  .handler(({ data }) => deleteTreatment(data));

export const createReplicates = createServerFn({ method: "POST" })
  .validator(replicateRequestSchema)
  .handler(({ data }) => addReplicates(data));

export const getUnitDetail = createServerFn({ method: "GET" })
  .validator(
    unitRequestSchema.extend({ queue: z.literal("pending").optional() }),
  )
  .handler(({ data: { observation, treatment, queue, ...ref } }) =>
    unitWorkbench(ref, { observation, treatment, queue }),
  );

export const updateUnit = createServerFn({ method: "POST" })
  .validator(unitUpdateSchema)
  .handler(({ data }) => updateUnitService(data));

export const updateUnitsTreatment = createServerFn({ method: "POST" })
  .validator(unitsTreatmentUpdateSchema)
  .handler(({ data }) => moveUnits(data));

export const updateUnitBaselines = createServerFn({ method: "POST" })
  .validator(unitBaselinesUpdateSchema)
  .handler(({ data }) => setUnitBaselines(data));

export const removeUnit = createServerFn({ method: "POST" })
  .validator(unitRefSchema)
  .handler(({ data }) => deleteUnit(data));

export const createCultureEvents = createServerFn({ method: "POST" })
  .validator(cultureEventsRequestSchema)
  .handler(async ({ data }) =>
    recordCultureEvents(data, undefined, (await requireAccount()).id),
  );

export const removeCultureEvent = createServerFn({ method: "POST" })
  .validator(cultureEventRefSchema)
  .handler(({ data }) => deleteCultureEvent(data));

export const createObservation = createServerFn({ method: "POST" })
  .validator(observationRecordSchema)
  .handler(async ({ data }) =>
    recordObservation(data, undefined, (await requireAccount()).id),
  );

export const updateObservation = createServerFn({ method: "POST" })
  .validator(observationUpdateSchema)
  .handler(({ data }) => updateObservationService(data));

export const removeObservation = createServerFn({ method: "POST" })
  .validator(observationRefSchema)
  .handler(({ data }) => deleteObservation(data));

export const updateManualReadings = createServerFn({ method: "POST" })
  .validator(manualReadingsRequestSchema)
  .handler(async ({ data }) =>
    recordManualReadings(data, undefined, (await requireAccount()).id),
  );

export const updateObservationImages = createServerFn({ method: "POST" })
  .validator(observationImageAssignmentSchema)
  .handler(async ({ data }) =>
    assignObservationImages(data, undefined, (await requireAccount()).id),
  );

export const removeObservationImage = createServerFn({ method: "POST" })
  .validator(
    observationImageRefSchema.extend({
      returnToInbox: z.boolean().default(true),
    }),
  )
  .handler(async ({ data }) =>
    unassignObservationImage(
      data,
      undefined,
      data.returnToInbox ? (await requireAccount()).id : undefined,
    ),
  );

export const createImageAnalysisRetry = createServerFn({ method: "POST" })
  .validator(observationImageRefSchema)
  .handler(async ({ data }) => {
    await retryObservationImageAnalysis(data);
  });

export const archiveExperiment = createServerFn({ method: "POST" })
  .validator(experimentRefSchema)
  .handler(({ data }) => archiveExperimentService(data));

export const unarchiveExperiment = createServerFn({ method: "POST" })
  .validator(reopenExperimentSchema)
  .handler(({ data }) => unarchiveExperimentService(data));

export const setExperimentVersionPin = createServerFn({ method: "POST" })
  .validator(experimentVersionPinSchema)
  .handler(({ data }) => setExperimentVersionPinService(data));
