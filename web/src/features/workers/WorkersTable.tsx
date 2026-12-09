import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { hardwareLabel } from "../../domain/workers/fitness";
import type { WorkerPresence } from "../../domain/workers/presence";
import type { WorkerOverview } from "../../domain/workers/read-model";
import type { WorkerActivity } from "../../domain/workers/schema";
import { removeWorker } from "../../functions/workers";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Status } from "../../ui/kit/Status";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { toast } from "../../ui/kit/Toast";
import { formatAge } from "../../ui/relative-time";
import {
  workerActivityLabel,
  workerPresenceLabel,
  workerPresenceTone,
} from "./labels";

export function WorkersTable({
  workers,
  empty,
  variant = "outlined",
}: {
  workers: WorkerOverview[];
  empty: ReactNode;
  variant?: "outlined" | "borderless";
}) {
  useRouteRefresh(5000);
  return (
    <Table
      narrow="cards"
      variant={variant}
      aria-label={m.workers_label()}
      empty={workers.length === 0 ? empty : undefined}
    >
      <TableHeader>
        <tr>
          <TableHead>{m.worker_label()}</TableHead>
          <TableHead>{m.worker_owner_label()}</TableHead>
          <TableHead className="w-28">{m.status_label()}</TableHead>
          <TableHead>{m.worker_hardware_label()}</TableHead>
          <TableHead>{m.worker_column_activity()}</TableHead>
          <TableHead className="w-36">{m.worker_column_seen()}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{m.column_actions()}</span>
          </TableHead>
        </tr>
      </TableHeader>
      <TableBody>
        {workers.map((worker) => (
          <WorkerRow key={worker.workerId} worker={worker} />
        ))}
      </TableBody>
    </Table>
  );
}

function WorkerRow({ worker }: { worker: WorkerOverview }) {
  return (
    <TableRow>
      <TableCell cellSlot="title">{worker.workerId}</TableCell>
      <TableCell cellLabel={m.worker_owner_label()}>
        {worker.ownerName ?? m.worker_owner_shared()}
      </TableCell>
      <TableCell cellLabel={m.status_label()}>
        <Status tone={workerPresenceTone(worker.presence)}>
          {workerPresenceLabel(worker.presence)}
        </Status>
      </TableCell>
      <TableCell cellLabel={m.worker_hardware_label()}>
        {worker.hardware ? (
          `${hardwareLabel(worker.hardware)} · ${worker.hardware.accelerator.toUpperCase()}`
        ) : (
          <Absent />
        )}
      </TableCell>
      <TableCell cellLabel={m.worker_column_activity()}>
        <Activity activity={worker.activity} presence={worker.presence} />
      </TableCell>
      <TableCell
        cellLabel={m.worker_column_seen()}
        className="whitespace-nowrap"
      >
        {worker.lastSeenSeconds === null ? (
          <Text as="span" type="tertiary">
            {m.worker_never_seen()}
          </Text>
        ) : (
          formatAge(worker.lastSeenSeconds)
        )}
      </TableCell>
      <TableCell cellSlot="actions" className="text-end">
        {worker.removable ? (
          <RemoveWorkerAction workerId={worker.workerId} />
        ) : null}
      </TableCell>
    </TableRow>
  );
}

function RemoveWorkerAction({ workerId }: { workerId: string }) {
  const confirmDestructive = useConfirmDestructive();

  return (
    <ActionIcon
      icon={Trash2}
      size="small"
      danger
      title={m.worker_remove_confirm()}
      onClick={() =>
        confirmDestructive({
          title: m.worker_remove_title({ name: workerId }),
          content: m.worker_remove_description(),
          confirmLabel: m.worker_remove_confirm(),
          failure: m.worker_not_removed(),
          onConfirm: async () => {
            await removeWorker({ data: { workerId } });
          },
          onSuccess: () => {
            toast.success(m.worker_removed({ name: workerId }));
          },
        })
      }
    />
  );
}

function Activity({
  activity,
  presence,
}: {
  activity: WorkerActivity | null;
  presence: WorkerPresence;
}) {
  if (presence !== "online") return <Absent />;
  if (!activity) {
    return (
      <Text as="span" type="secondary">
        {m.worker_activity_idle()}
      </Text>
    );
  }
  if (activity.kind === "inference") {
    return workerActivityLabel(activity);
  }
  return (
    <TextLink
      render={
        <Link
          to="/models/$model/runs/$runId"
          params={{
            model: activity.subject.modelId,
            runId: activity.subject.runId,
          }}
        />
      }
    >
      {workerActivityLabel(activity)}
    </TextLink>
  );
}
