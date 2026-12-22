import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import type { TrainingReadiness } from "../../domain/corpus/read-model";
import type { ModelTag } from "../../domain/corpus/schema";
import {
  type TrainingOverrides,
  trainingOverridesSchema,
} from "../../domain/training/parameters";
import {
  DEFAULT_TRAINING_PRESET_ID,
  effectiveOverrides,
  resolveTrainingRecipe,
  type TrainingPresetId,
  trainingPresetIdSchema,
} from "../../domain/training/recipes";
import { selectPreferredTrainingWorker } from "../../domain/workers/fitness";
import { createTrainingRun, getTrainingCounts } from "../../functions/training";
import { m } from "../../paraglide/messages";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Checkbox } from "../../ui/kit/Checkbox";
import { Flexbox } from "../../ui/kit/Flex";
import { Form } from "../../ui/kit/Form";
import { Icon } from "../../ui/kit/Icon";
import { Select } from "../../ui/kit/Select";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { trainingPresetDescription, trainingPresetLabel } from "./labels";
import { TrainingParametersForm } from "./TrainingParametersForm";
import {
  TrainingHardwareWarning,
  TrainingWorkerSelect,
  trainingWorkerHint,
} from "./TrainingWorkerSelect";

const FORM_ID = "train";

interface TrainingSet {
  confirmedTrain: number;
  validation: number;
  model: string;
  tags: ModelTag[];
  medianFrameLongEdge: number | null;
  training: TrainingReadiness;
}

export function TrainDialog({
  set,
  open,
  onClose,
}: {
  set: TrainingSet;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={open}>
      {(afterClose) => (
        <TrainSession
          set={set}
          open={open}
          onClose={onClose}
          afterClose={afterClose}
        />
      )}
    </DialogSession>
  );
}

function TrainSession({
  set: {
    model,
    confirmedTrain,
    validation,
    tags,
    medianFrameLongEdge,
    training,
  },
  open,
  onClose,
  afterClose,
}: {
  set: TrainingSet;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [presetId, setPresetId] = useState<TrainingPresetId>(
    DEFAULT_TRAINING_PRESET_ID,
  );
  const [overrides, setOverrides] = useState<TrainingOverrides>({});
  const [targetWorkerId, setTargetWorkerId] = useState(() =>
    selectPreferredTrainingWorker(training.workers),
  );
  const [scope, setScope] = useState<string[]>([]);
  const [scoped, setScoped] = useState<{
    scope: string[];
    counts: {
      confirmedTrain: number;
      validation: number;
      medianFrameLongEdge: number | null;
    } | null;
  } | null>(null);
  useEffect(() => {
    if (!scope.length) return;
    let current = true;
    void getTrainingCounts({ data: { model, tags: scope } }).then(
      (counts) => {
        if (current) setScoped({ scope, counts });
      },
      () => {
        if (current) setScoped({ scope, counts: null });
      },
    );
    return () => {
      current = false;
    };
  }, [model, scope]);
  const counts = !scope.length
    ? { confirmedTrain, validation, medianFrameLongEdge }
    : scoped?.scope === scope
      ? scoped.counts
      : null;
  const countsReady = Boolean(counts?.confirmedTrain && counts.validation);
  const profile = counts
    ? {
        trainImages: counts.confirmedTrain,
        medianFrameLongEdge: counts.medianFrameLongEdge,
      }
    : undefined;
  const parsed = trainingOverridesSchema.safeParse(overrides);
  const valid = countsReady && parsed.success;
  const invalidFields = new Set(
    parsed.error?.issues.map((issue) => issue.path[0]),
  );
  const validOverrides =
    parsed.data ??
    Object.fromEntries(
      Object.entries(overrides).filter(([key]) => !invalidFields.has(key)),
    );
  const { parameters } = resolveTrainingRecipe(
    presetId,
    validOverrides,
    profile,
  );
  // Automatic assignment only schedules onto shared (non-personal) workers.
  const awaitsSharedWorker =
    targetWorkerId === null &&
    !training.workers.some((worker) => worker.online && !worker.personal);

  function updateOverrides(id: TrainingPresetId, draft: TrainingOverrides) {
    setOverrides(effectiveOverrides(id, draft));
  }

  const submit = () => {
    if (!valid) return;
    void action.run(
      () =>
        createTrainingRun({
          data: {
            model,
            tagIds: scope,
            preset: presetId,
            overrides,
            targetWorkerId,
          },
        }),
      m.training_not_started(),
      {
        onSuccess: () => {
          onClose();
          toast.success(m.training_queued());
        },
      },
    );
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.training_dialog_title()}
      okText={m.training_button()}
      formId={FORM_ID}
      busy={action.busy}
      okDisabled={!valid}
      width="wide"
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        {awaitsSharedWorker ? (
          <Alert type="info" title={m.training_worker_unavailable()} />
        ) : null}
        {tags.length > 0 && (
          <Form.Field
            fieldset
            label={m.corpus_training_scope()}
            desc={m.corpus_scope_hint()}
          >
            <Flexbox horizontal gap={12} wrap="wrap">
              {tags.map((t) => (
                <Checkbox
                  key={t.id}
                  checked={scope.includes(t.id)}
                  disabled={action.busy}
                  onChange={(checked) =>
                    setScope(
                      checked
                        ? [...scope, t.id]
                        : scope.filter((id) => id !== t.id),
                    )
                  }
                >
                  {t.name}
                </Checkbox>
              ))}
            </Flexbox>
          </Form.Field>
        )}
        {countsReady && counts ? (
          <Text size="xs" type="secondary">
            {m.training_scope_counts({
              train: counts.confirmedTrain,
              val: counts.validation,
            })}
          </Text>
        ) : !counts && scoped?.scope !== scope ? (
          <Flexbox
            horizontal
            align="center"
            gap={8}
            role="status"
            aria-live="polite"
          >
            <Text as="span" size="xs" type="tertiary" className="flex">
              <Icon icon={LoaderCircle} size={12} spin />
            </Text>
            <Text as="span" size="xs" type="secondary">
              {m.training_counts_loading()}
            </Text>
          </Flexbox>
        ) : (
          <Alert
            type="warning"
            title={
              counts
                ? m.training_scope_counts({
                    train: counts.confirmedTrain,
                    val: counts.validation,
                  })
                : m.training_counts_failed()
            }
            description={
              counts && (!counts.confirmedTrain || !counts.validation)
                ? m.training_scope_required()
                : undefined
            }
          />
        )}
        <Form.Field
          label={m.training_preset()}
          desc={trainingPresetDescription(presetId)}
        >
          <Select
            value={presetId}
            disabled={action.busy}
            options={trainingPresetIdSchema.options.map((id) => ({
              value: id,
              label: trainingPresetLabel(id),
            }))}
            onChange={(id) => {
              setPresetId(id);
              updateOverrides(id, overrides);
            }}
          />
        </Form.Field>
        <Form.Field
          label={m.worker_label()}
          desc={trainingWorkerHint(training.workers, targetWorkerId)}
        >
          <TrainingWorkerSelect
            workers={training.workers}
            value={targetWorkerId}
            onChange={setTargetWorkerId}
            disabled={action.busy}
          />
        </Form.Field>
        <TrainingHardwareWarning
          workers={training.workers}
          targetWorkerId={targetWorkerId}
          parameters={parameters}
        />
        {counts && parsed.success && (
          <Text size="xs">
            {m.training_plan({
              size: parameters.imgsz,
              framing: parameters.tile
                ? m.training_plan_tile({ size: parameters.tile })
                : m.parameter_tile_unset(),
              epochs: parameters.epochs,
              batch: parameters.batch ?? m.auto_label(),
            })}
          </Text>
        )}
        <TrainingParametersForm
          parameters={parameters}
          issues={parsed.error?.issues ?? []}
          overrides={overrides}
          onChange={(draft) => updateOverrides(presetId, draft)}
          disabled={action.busy}
        />
      </Form>
    </FormDialog>
  );
}
