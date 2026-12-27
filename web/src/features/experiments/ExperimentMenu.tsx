import { useNavigate } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  Bookmark,
  Camera,
  Download,
  Images,
  Pencil,
  Pin,
  Rows3,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { ObservationFrame } from "../../domain/experiments/read-model";
import type { Experiment } from "../../domain/experiments/schema";
import { identifierLabel } from "../../domain/identifiers/schema";
import {
  archiveExperiment,
  getExperimentArchiveGaps,
  removeExperiment,
  setExperimentVersionPin,
  unarchiveExperiment,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Alert } from "../../ui/kit/Alert";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Form } from "../../ui/kit/Form";
import { confirmModal } from "../../ui/kit/Modal";
import { Select } from "../../ui/kit/Select";
import { toast } from "../../ui/kit/Toast";
import { ArchiveGapsNote, hasGaps } from "./ArchiveGapsNote";
import { CaptureDayDialog } from "./CaptureDayDialog";
import { ExperimentDialog } from "./ExperimentDialog";
import type { ModelOption } from "./ModelField";

function describeVersion(
  versionId: string,
  versions: readonly { id: string }[],
  defaultVersionId: string | null,
  { markDefault = true }: { markDefault?: boolean } = {},
): string {
  const short = identifierLabel(versionId);
  const index = versions.findIndex((item) => item.id === versionId);
  const ordinal = index >= 0 ? versions.length - index : null;
  const isDefault = markDefault && defaultVersionId === versionId;
  if (ordinal !== null && isDefault) {
    return m.exp_version_option_default({ number: ordinal, version: short });
  }
  if (ordinal !== null) {
    return m.exp_version_option({ number: ordinal, version: short });
  }
  return m.exp_version_option_retired({ version: short });
}

export function ExperimentMenu({
  experiment,
  observations,
  hasRecords,
  releases,
  models,
  versions,
  defaultVersionId,
  onReleases,
}: {
  experiment: Experiment;
  observations: readonly ObservationFrame[];
  hasRecords: boolean;
  /** How many results are published. An experiment with one stays. */
  releases: number;
  models: ModelOption[];
  versions: { id: string }[];
  defaultVersionId: string | null;
  onReleases: () => void;
}) {
  const confirmDestructive = useConfirmDestructive();
  const navigate = useNavigate();
  const navigateAfterWrite = useNavigateAfterWrite();
  const [dialog, setDialog] = useState<
    "capture" | "edit" | "version" | "reopen" | null
  >(null);
  const closeDialog = () => setDialog(null);
  const action = useAsyncAction();
  const archived = experiment.archivedAt !== null;
  const archive = () =>
    action.run(
      () => archiveExperiment({ data: { experiment: experiment.id } }),
      m.experiment_not_saved(),
      {
        onSuccess: () =>
          toast.success(
            hasRecords ? m.exp_archived_toast() : m.exp_archived_plain_toast(),
          ),
      },
    );
  /** Archives at once, unless photographs would be frozen without a reading. */
  const requestArchive = async () => {
    const checked = await action.run(
      () => getExperimentArchiveGaps({ data: { experiment: experiment.id } }),
      m.experiment_not_saved(),
      { invalidate: false },
    );
    if (!checked.ok) return;
    const gaps = checked.value;
    if (!gaps || !hasGaps(gaps)) {
      await archive();
      return;
    }
    confirmModal({
      title: m.exp_archive_gaps_title(),
      content: (
        <ArchiveGapsNote
          gaps={gaps}
          description={m.exp_archive_gaps_description()}
        />
      ),
      okText: m.exp_archive_anyway(),
      onOk: async () => {
        const result = await archive();
        // Re-throw so the dialog stays open for another try.
        if (!result.ok) throw result.error;
      },
    });
  };

  const items: DropdownItem[] = [
    {
      key: "export",
      icon: Download,
      label: m.experiment_export(),
      href: `/experiments/${experiment.id}/workbook`,
    },
    {
      key: "export-long",
      icon: Rows3,
      label: m.experiment_export_long(),
      href: `/experiments/${experiment.id}/records.csv`,
    },
    {
      key: "releases",
      icon: Bookmark,
      label: m.release_menu(),
      onClick: onReleases,
    },
    {
      key: "sources",
      icon: Images,
      label: m.corpus_manage_sources(),
      onClick: () =>
        void navigate({
          to: "/models/$model",
          params: { model: experiment.modelId },
          search: { tab: "samples", sources: true },
        }),
    },
    {
      key: "archive",
      icon: archived ? ArchiveRestore : Archive,
      label: archived ? m.exp_reopen() : m.exp_archive(),
      disabled: action.busy,
      onClick: () => {
        if (archived) {
          if (experiment.pinnedVersionId) {
            setDialog("reopen");
          } else {
            void action.run(
              () =>
                unarchiveExperiment({
                  data: { experiment: experiment.id, followDefault: false },
                }),
              m.experiment_not_saved(),
              {
                onSuccess: () => toast.success(m.exp_reopened_toast()),
              },
            );
          }
          return;
        }
        void requestArchive();
      },
    },
  ];
  if (!archived) {
    items.unshift({
      key: "capture",
      icon: Camera,
      label: m.capture_menu(),
      onClick: () => setDialog("capture"),
    });
    items.push(
      {
        key: "version",
        icon: Pin,
        label: m.exp_version_settings(),
        onClick: () => setDialog("version"),
      },
      { type: "divider" },
      {
        key: "edit",
        icon: Pencil,
        label: m.experiment_menu_edit(),
        onClick: () => setDialog("edit"),
      },
      {
        key: "delete",
        icon: Trash2,
        danger: true,
        disabled: hasRecords || releases > 0,
        label: m.experiment_menu_delete(),
        onClick: () =>
          confirmDestructive({
            title: m.item_delete_title({ name: experiment.name }),
            confirmLabel: m.experiment_delete(),
            failure: m.experiment_not_deleted(),
            onConfirm: async () => {
              await removeExperiment({ data: { experiment: experiment.id } });
            },
            onSuccess: async () => {
              toast.success(m.item_deleted({ name: experiment.name }));
              await navigateAfterWrite({ to: "/experiments" });
            },
            invalidate: false,
          }),
      },
    );
  }

  return (
    <>
      <PageMenu
        label={m.item_actions({ name: experiment.name })}
        items={items}
      />
      <ReopenDialog
        experiment={experiment}
        versions={versions}
        defaultVersionId={defaultVersionId}
        open={dialog === "reopen"}
        onClose={closeDialog}
      />
      <VersionSettingsDialog
        experiment={experiment}
        versions={versions}
        defaultVersionId={defaultVersionId}
        open={dialog === "version" && !archived}
        onClose={closeDialog}
      />
      <CaptureDayDialog
        experiment={experiment}
        observations={observations}
        open={dialog === "capture" && !archived}
        onClose={closeDialog}
      />
      <ExperimentDialog
        observations={observations}
        releases={releases}
        models={models}
        experiment={experiment}
        open={dialog === "edit"}
        onClose={closeDialog}
      />
    </>
  );
}

interface ExperimentVersionDialogProps {
  experiment: Experiment;
  versions: readonly { id: string }[];
  defaultVersionId: string | null;
  open: boolean;
  onClose: () => void;
}

function ReopenDialog(props: ExperimentVersionDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <ReopenDialogSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function ReopenDialogSession({
  experiment,
  versions,
  defaultVersionId,
  open,
  onClose,
  afterClose,
}: ExperimentVersionDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const [follow, setFollow] = useState(defaultVersionId !== null);
  const [previousDefault, setPreviousDefault] = useState(defaultVersionId);
  if (defaultVersionId !== previousDefault) {
    setPreviousDefault(defaultVersionId);
    setFollow(defaultVersionId !== null);
  }
  const effectiveFollow = defaultVersionId !== null && follow;

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.exp_reopen()}
      okText={m.exp_reopen()}
      formId="reopen-experiment"
      busy={action.busy}
    >
      <Form
        id="reopen-experiment"
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(
            () =>
              unarchiveExperiment({
                data: {
                  experiment: experiment.id,
                  followDefault: effectiveFollow,
                },
              }),
            m.experiment_not_saved(),
            {
              onSuccess: () => {
                onClose();
                toast.success(m.exp_reopened_toast());
              },
            },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <Form.Field label={m.exp_lock()}>
          <Select
            disabled={action.busy}
            value={effectiveFollow ? "default" : "pin"}
            options={[
              {
                value: "default",
                disabled: defaultVersionId === null,
                label: defaultVersionId
                  ? m.exp_resume_default()
                  : m.exp_resume_default_unavailable({
                      reason: m.exp_no_version(),
                    }),
              },
              {
                value: "pin",
                label: m.exp_keep_pin({
                  version: describeVersion(
                    experiment.pinnedVersionId ?? "",
                    versions,
                    defaultVersionId,
                  ),
                }),
              },
            ]}
            onChange={(value) => setFollow(value === "default")}
          />
        </Form.Field>
      </Form>
    </FormDialog>
  );
}

function VersionSettingsDialog(props: ExperimentVersionDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <VersionSettingsSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function VersionSettingsSession({
  experiment,
  versions,
  defaultVersionId,
  open,
  onClose,
  afterClose,
}: ExperimentVersionDialogProps & { afterClose: () => void }) {
  const action = useAsyncAction({ report: "inline" });
  const [pin, setPin] = useState<string | null>(experiment.pinnedVersionId);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.exp_version_settings_title()}
      okText={m.experiment_save_changes()}
      formId="experiment-version"
      busy={action.busy}
    >
      <Form
        id="experiment-version"
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(
            () =>
              setExperimentVersionPin({
                data: { experiment: experiment.id, versionId: pin },
              }),
            m.experiment_not_saved(),
            { onSuccess: onClose },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        <Form.Field label={m.exp_lock()}>
          <Select
            disabled={action.busy}
            value={pin ?? ""}
            onChange={(value) => setPin(value || null)}
            options={[
              {
                value: "",
                label: defaultVersionId
                  ? m.exp_follow_version({
                      version: describeVersion(
                        defaultVersionId,
                        versions,
                        defaultVersionId,
                        { markDefault: false },
                      ),
                    })
                  : m.exp_follow(),
              },
              ...(experiment.pinnedVersionId &&
              !versions.some(
                (version) => version.id === experiment.pinnedVersionId,
              )
                ? [
                    {
                      value: experiment.pinnedVersionId,
                      disabled: true,
                      label: describeVersion(
                        experiment.pinnedVersionId,
                        versions,
                        defaultVersionId,
                      ),
                    },
                  ]
                : []),
              ...versions.map((version) => ({
                value: version.id,
                label: describeVersion(version.id, versions, defaultVersionId),
              })),
            ]}
          />
        </Form.Field>
      </Form>
    </FormDialog>
  );
}
