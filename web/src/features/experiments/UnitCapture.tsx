import { Camera, SkipForward, Sprout } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { captureRound, nextToCapture } from "../../domain/experiments/capture";
import { cultureEventIsTerminal } from "../../domain/experiments/culture-events";
import { unitPhotoFilename } from "../../domain/experiments/naming";
import type { PhotoSlot } from "../../domain/experiments/read-model";
import type {
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import { sourceImageFileError } from "../../domain/images/canonical";
import { updateObservationImages } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import { isOvertaken } from "../../ui/errors";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { ProgressMeter } from "../../ui/kit/Progress";
import { Select } from "../../ui/kit/Select";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { previewSrc } from "../../ui/viewport/picture";
import { storePhoto } from "../upload/client";
import { imageFileErrorLabel } from "../upload/labels";
import { observationLabel } from "./labels";
import { RecordCultureEventDialog } from "./RecordCultureEventDialog";
import { TreatmentName } from "./TreatmentName";

const ALL_TREATMENTS = "all";

/** Photographs an observation one unit at a time, so that a photo belongs to its unit from the moment it is taken. */
export function UnitCapture({
  experiment,
  observation,
  observations,
  treatments,
  slots,
  treatment,
  unit,
  finish,
  onTreatment,
  onUnit,
}: {
  experiment: string;
  observation: ExperimentObservation;
  observations: ExperimentObservation[];
  treatments: readonly Treatment[];
  slots: readonly PhotoSlot[];
  treatment?: string;
  /** The unit asked for; without one, the first still waiting. */
  unit?: string;
  /** Leads on once every unit is photographed. */
  finish: ReactNode;
  onTreatment: (treatment: string | undefined) => void;
  onUnit: (unit: string | undefined) => void;
}) {
  const round = captureRound(slots, observation.observedOn, treatment);
  const { units, taken, waiting } = round;
  const current = units.find((slot) => slot.id === unit) ?? waiting[0];
  const next = current && nextToCapture(round, current.id);
  const total = taken + waiting.length;
  // Leaving a unit gives up the photo on its way there.
  const [sending, setSending] = useState(false);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <div className="flex gap-2">
        {treatments.length > 1 ? (
          <Select
            aria-label={m.treatment_label()}
            disabled={sending}
            className="min-w-0 flex-1"
            options={[
              {
                value: ALL_TREATMENTS,
                label: m.experiment_units_all_treatments(),
              },
              ...treatments.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            value={treatment ?? ALL_TREATMENTS}
            onChange={(value) =>
              onTreatment(value === ALL_TREATMENTS ? undefined : value)
            }
          />
        ) : null}
        <Select
          aria-label={m.experiment_column_unit()}
          disabled={sending}
          className="min-w-0 flex-1"
          placeholder={m.experiment_column_unit()}
          options={units.map((slot) => ({
            value: slot.id,
            label: slot.photo
              ? m.capture_unit_taken({ unit: slot.code })
              : slot.code,
          }))}
          value={current?.id ?? null}
          onChange={onUnit}
        />
      </div>
      <ProgressMeter
        label={m.capture_taken()}
        count={m.progress_count({ completed: taken, total })}
        value={taken}
        max={total}
      />
      {current ? (
        <CapturedUnit
          key={current.id}
          experiment={experiment}
          observation={observation}
          observations={observations}
          treatment={treatments.find((item) => item.id === current.treatment)}
          slot={current}
          skippable={next !== null}
          onSending={setSending}
          onStay={() => onUnit(current.id)}
          onNext={() => onUnit(next?.id)}
        />
      ) : (
        <EmptyPlace variant="outlined">
          <Empty
            icon={Camera}
            title={taken > 0 ? m.capture_done() : m.capture_no_units()}
            action={finish}
          />
        </EmptyPlace>
      )}
    </div>
  );
}

/** A photo taken for a unit but not saved. */
interface HeldPhoto {
  file: File;
  /** Set once its content is stored, so that another try only has to place it. */
  digest?: string;
  /** Someone else changed the unit's photo meanwhile, which has to be seen before this one replaces it. */
  overtaken?: boolean;
}

function CapturedUnit({
  experiment,
  observation,
  observations,
  treatment,
  slot,
  skippable,
  onSending,
  onStay,
  onNext,
}: {
  experiment: string;
  observation: ExperimentObservation;
  observations: ExperimentObservation[];
  treatment: Treatment | undefined;
  slot: PhotoSlot;
  skippable: boolean;
  onSending: (sending: boolean) => void;
  /** Keeps to this unit even once it is photographed. */
  onStay: () => void;
  onNext: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [stored, setStored] = useState(0);
  const [held, setHeld] = useState<HeldPhoto | null>(null);
  const [marking, setMarking] = useState(false);
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  useEffect(() => () => upload.current?.abort(), []);

  const take = async ({ file, digest: known }: HeldPhoto) => {
    const leaving = new AbortController();
    upload.current = leaving;
    // The photo on screen as this one was taken is the one it replaces.
    const replaces = slot.photo;
    let digest = known;
    onSending(true);
    setStored(known ? 1 : 0);
    setHeld(null);
    const result = await action.run(
      async () => {
        const error = sourceImageFileError(file);
        if (error) throw new Error(imageFileErrorLabel(error));
        digest ??= (await storePhoto(file, setStored, leaving.signal)).digest;
        await updateObservationImages({
          data: {
            experiment,
            observation: observation.id,
            images: [
              {
                unit: slot.id,
                digest,
                filename: unitPhotoFilename(slot.code, file.name),
                replaces,
              },
            ],
          },
        });
      },
      m.capture_not_saved({ unit: slot.code }),
      {
        onSuccess: () => {
          onSending(false);
          onNext();
        },
      },
    );
    if (result.ok) return;
    const overtaken = isOvertaken(result.error);
    if (overtaken) onStay();
    onSending(false);
    setHeld({ file, digest, overtaken });
  };
  const again = held && (
    <Button size="small" onClick={() => void take(held)}>
      {held.overtaken ? m.capture_use_mine() : m.retry_action()}
    </Button>
  );

  return (
    <Block variant="outlined" padding={16} gap={16}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Text as="h2" size="xl" weight="semibold">
            {slot.code}
          </Text>
          {treatment ? (
            <Text type="secondary">
              <TreatmentName treatment={treatment} />
            </Text>
          ) : null}
        </div>
        {slot.photo ? (
          <Tag color="success">{m.capture_taken()}</Tag>
        ) : slot.leftOn === observation.observedOn ? (
          <Tag>{m.capture_left()}</Tag>
        ) : null}
      </div>
      {slot.photo || slot.previous ? (
        <div className="grid grid-cols-2 gap-3">
          {slot.photo ? (
            <UnitPhotoFigure
              digest={slot.photo}
              caption={observationLabel(observation)}
            />
          ) : null}
          {slot.previous ? (
            <UnitPhotoFigure
              digest={slot.previous.digest}
              caption={m.capture_previous({
                day: formatDay(slot.previous.observedOn),
              })}
            />
          ) : null}
        </div>
      ) : null}
      {action.error ? (
        <Alert
          type="error"
          {...action.error}
          action={
            held?.overtaken ? (
              <Button
                size="small"
                onClick={() =>
                  void action.run(
                    async () => {},
                    m.experiment_units_not_loaded(),
                  )
                }
              >
                {m.unit_photo_load_latest()}
              </Button>
            ) : (
              again
            )
          }
        />
      ) : held?.overtaken ? (
        <Alert
          type="warning"
          title={m.capture_confirm({ unit: slot.code })}
          action={again}
        />
      ) : null}
      {action.busy && !held ? (
        <ProgressMeter
          label={
            stored < 1 ? m.observation_photos_uploading() : m.upload_saving()
          }
          count={null}
          value={stored}
          max={1}
        />
      ) : null}
      <input
        accept="image/*"
        aria-label={m.capture_take()}
        capture="environment"
        className="hidden"
        disabled={action.busy}
        onChange={(event) => {
          const [file] = event.currentTarget.files ?? [];
          // Taking the same file again still counts as a change.
          event.currentTarget.value = "";
          if (file) void take({ file });
        }}
        ref={camera}
        tabIndex={-1}
        type="file"
      />
      <Button
        block
        size="large"
        type="primary"
        icon={Camera}
        loading={action.busy}
        onClick={() => camera.current?.click()}
      >
        {slot.photo ? m.capture_retake() : m.capture_take()}
      </Button>
      <div className="grid grid-cols-2 gap-2">
        <Button
          icon={SkipForward}
          disabled={action.busy || !skippable}
          onClick={onNext}
        >
          {slot.photo ? m.unit_next() : m.capture_skip()}
        </Button>
        <Button
          icon={Sprout}
          disabled={action.busy}
          onClick={() => setMarking(true)}
        >
          {m.culture_event_menu_record()}
        </Button>
      </div>
      <RecordCultureEventDialog
        experiment={experiment}
        choice={{ units: [slot] }}
        defaultObservationId={observation.id}
        observations={observations}
        open={marking}
        onClose={() => setMarking(false)}
        onDone={(type) => {
          setMarking(false);
          // A unit that has left needs no photo.
          if (cultureEventIsTerminal(type)) onNext();
        }}
      />
    </Block>
  );
}

function UnitPhotoFigure({
  digest,
  caption,
}: {
  digest: string;
  caption: string;
}) {
  return (
    <figure className="flex flex-col gap-1">
      <Block variant="outlined" padding={0} className="overflow-hidden">
        <img
          alt=""
          className="aspect-square w-full object-cover"
          decoding="async"
          src={previewSrc(digest)}
        />
      </Block>
      <Text as="figcaption" size="xs" type="secondary">
        {caption}
      </Text>
    </figure>
  );
}
