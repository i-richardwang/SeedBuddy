import { ChevronDown, CircleMinus, ClipboardPen } from "lucide-react";
import { useState } from "react";

import {
  latestCultureEvent,
  observationOrdinals,
} from "../../domain/experiments/culture-events";
import type { Unit } from "../../domain/experiments/read-model";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { removeCultureEvent } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import {
  type AsyncAction,
  useAsyncAction,
} from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { type DropdownItem, DropdownMenu } from "../../ui/kit/DropdownMenu";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { cultureEventLabel, observationLabel } from "./labels";
import { RecordCultureEventDialog } from "./RecordCultureEventDialog";

const FORM_ID = "remove-culture-event";

function describeCultureEvent(
  item: Unit["events"][number],
  observations: readonly ExperimentObservation[],
): string {
  const observation = observations.find(
    (entry) => entry.id === item.observation,
  );
  return observation
    ? m.culture_event_at({
        event: cultureEventLabel(item.type),
        observation: observationLabel(observation),
      })
    : cultureEventLabel(item.type);
}

export function CultureMenu({
  experiment,
  unit,
  defaultObservationId,
  readOnly,
  observations,
}: {
  defaultObservationId?: string;
  readOnly: boolean;
  experiment: string;
  unit: Unit;
  observations: ExperimentObservation[];
}) {
  const confirmDestructive = useConfirmDestructive();
  const latest = latestCultureEvent(
    unit.events,
    observationOrdinals(observations),
  );
  const status = latest
    ? describeCultureEvent(latest, observations)
    : m.active_label();
  const [open, setOpen] = useState<"record" | "remove" | null>(null);
  const close = () => setOpen(null);
  const items: DropdownItem[] = [];
  if (observations.length > 0) {
    items.push({
      key: "record",
      icon: ClipboardPen,
      label: m.culture_event_menu_record(),
      onClick: () => setOpen("record"),
    });
  }
  if (unit.events.length === 1) {
    const sole = unit.events[0]!;
    const label = describeCultureEvent(sole, observations);
    items.push({
      key: "remove",
      icon: CircleMinus,
      danger: true,
      label: m.culture_event_menu_remove(),
      onClick: () =>
        confirmDestructive({
          title: m.item_delete_title({ name: label }),
          confirmLabel: m.culture_event_remove(),
          failure: m.culture_event_not_removed(),
          onConfirm: async () => {
            await removeCultureEvent({
              data: { experiment, event: sole.id },
            });
          },
          onSuccess: () => {
            toast.success(m.culture_event_removed({ event: label }));
          },
        }),
    });
  } else if (unit.events.length > 1) {
    items.push({
      key: "remove",
      icon: CircleMinus,
      danger: true,
      label: m.culture_event_menu_remove(),
      onClick: () => setOpen("remove"),
    });
  }
  if (readOnly || items.length === 0)
    return (
      <Text as="span" size="base">
        {status}
      </Text>
    );
  return (
    <>
      <DropdownMenu items={items} align="start">
        <Button
          flush="start"
          type="text"
          icon={ChevronDown}
          iconPosition="end"
          className="max-w-full"
        >
          <OverflowTooltip title={status}>
            <span className="min-w-0 truncate">{status}</span>
          </OverflowTooltip>
        </Button>
      </DropdownMenu>
      <RecordCultureEventDialog
        defaultObservationId={defaultObservationId}
        experiment={experiment}
        choice={{ units: [unit] }}
        observations={observations}
        open={open === "record"}
        onClose={close}
        onDone={close}
      />
      <RemoveCultureEventDialog
        experiment={experiment}
        unit={unit}
        observations={observations}
        open={open === "remove"}
        onClose={close}
      />
    </>
  );
}

function RemoveCultureEventDialog(props: {
  experiment: string;
  unit: Unit;
  observations: ExperimentObservation[];
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <RemoveCultureEventSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function RemoveCultureEventSession({
  experiment,
  unit,
  observations,
  open,
  onClose,
  afterClose,
}: {
  experiment: string;
  unit: Unit;
  observations: ExperimentObservation[];
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.culture_event_remove()}
      okText={m.culture_event_remove()}
      formId={FORM_ID}
      busy={action.busy}
      danger
    >
      <RemoveCultureEventForm
        experiment={experiment}
        unit={unit}
        observations={observations}
        action={action}
        onDone={onClose}
      />
    </FormDialog>
  );
}

function RemoveCultureEventForm({
  experiment,
  unit,
  observations,
  action,
  onDone,
}: {
  experiment: string;
  unit: Unit;
  observations: ExperimentObservation[];
  action: AsyncAction;
  onDone: () => void;
}) {
  const { events } = unit;
  const [event, setEvent] = useState(events.at(-1)?.id ?? "");

  return (
    <Form
      id={FORM_ID}
      onSubmit={(formEvent) => {
        formEvent.preventDefault();
        const removed = events.find((item) => item.id === event);
        if (!removed) return;
        void action.run(
          () => removeCultureEvent({ data: { experiment, event } }),
          m.culture_event_not_removed(),
          {
            onSuccess: () => {
              toast.success(
                m.culture_event_removed({
                  event: describeCultureEvent(removed, observations),
                }),
              );
              onDone();
            },
          },
        );
      }}
    >
      {action.error ? <Alert type="error" {...action.error} /> : null}
      <Form.Field label={m.status_label()} required>
        <Select
          disabled={action.busy}
          options={events.map((item) => ({
            label: describeCultureEvent(item, observations),
            value: item.id,
          }))}
          value={event}
          onChange={setEvent}
        />
      </Form.Field>
    </Form>
  );
}
