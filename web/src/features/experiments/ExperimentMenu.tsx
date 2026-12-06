import {
  Archive,
  ArchiveRestore,
  Download,
  Pencil,
  Pin,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { Experiment } from "../../domain/experiments/schema";
import { identifierLabel } from "../../domain/identifiers/schema";
import {
  archiveExperiment,
  removeExperiment,
  setExperimentVersionPin,
  unarchiveExperiment,
} from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { errorMessage } from "../../ui/errors";
import { FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import { Alert } from "../../ui/kit/Alert";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { toast } from "../../ui/kit/Toast";
import { ExperimentDialog } from "./ExperimentDialog";
import type { ModelOption } from "./ModelField";

function describeVersion(
  versionId: string,
  versions: readonly { id: string }[],
  defaultVersionId: string | null,
): string {
  const short = identifierLabel(versionId);
  const index = versions.findIndex((item) => item.id === versionId);
  const ordinal = index >= 0 ? versions.length - index : null;
  const isDefault = defaultVersionId === versionId;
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
  modelFixed,
  hasRecords,
  models,
  versions,
  defaultVersionId,
}: {
  experiment: Experiment;
  modelFixed: boolean;
  hasRecords: boolean;
  models: ModelOption[];
  versions: { id: string }[];
  defaultVersionId: string | null;
}) {
  const confirmDestructive = useConfirmDestructive();
  const navigateAfterWrite = useNavigateAfterWrite();
  const [editing, setEditing] = useState(false);

  const action = useAsyncAction();
  const [setting, setSetting] = useState(false);
  const [pin, setPin] = useState<string | null>(experiment.pinnedVersionId);
  const archived = experiment.archivedAt !== null;
  const [reopening, setReopening] = useState(false);
  const [follow, setFollow] = useState(defaultVersionId !== null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const reopen = (followDefault: boolean) => {
    setDialogError(null);
    return action
      .run(
        () =>
          unarchiveExperiment({
            data: { experiment: experiment.id, followDefault },
          }),
        m.experiment_not_saved(),
        {
          onSuccess: () => {
            setReopening(false);
            toast.success(m.exp_reopened_toast());
          },
        },
      )
      .then((result) => {
        if (!result.ok) setDialogError(errorMessage(result.error));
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
      key: "archive",
      icon: experiment.archivedAt ? ArchiveRestore : Archive,
      label: experiment.archivedAt ? m.exp_reopen() : m.exp_archive(),
      disabled: action.busy,
      onClick: () => {
        if (archived) {
          if (experiment.pinnedVersionId) {
            setDialogError(null);
            setFollow(defaultVersionId !== null);
            setReopening(true);
          } else void reopen(false);
          return;
        }
        void action.run(
          () =>
            archiveExperiment({
              data: { experiment: experiment.id },
            }),
          m.experiment_not_saved(),
          {
            onSuccess: (updated) =>
              toast.success(
                updated.pinnedVersionId
                  ? m.exp_archived_toast()
                  : m.exp_archived_plain_toast(),
              ),
          },
        );
      },
    },
  ];
  if (!archived) {
    items.push(
      {
        key: "version",
        icon: Pin,
        label: m.exp_version_settings(),
        onClick: () => {
          setDialogError(null);
          setPin(experiment.pinnedVersionId);
          setSetting(true);
        },
      },
      { type: "divider" },
      {
        key: "edit",
        icon: Pencil,
        label: m.experiment_menu_edit(),
        onClick: () => setEditing(true),
      },
      {
        key: "delete",
        icon: Trash2,
        danger: true,
        disabled: hasRecords,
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
      <FormDialog
        open={reopening}
        onClose={() => setReopening(false)}
        title={m.exp_reopen()}
        okText={m.exp_reopen()}
        formId="reopen-experiment"
        busy={action.busy}
      >
        <Form
          id="reopen-experiment"
          onSubmit={(event) => {
            event.preventDefault();
            void reopen(follow);
          }}
        >
          {dialogError ? (
            <Alert
              type="error"
              title={m.experiment_not_saved()}
              description={dialogError}
            />
          ) : null}
          <Form.Field label={m.exp_lock()}>
            <Select
              disabled={action.busy}
              value={follow ? "default" : "pin"}
              options={[
                {
                  value: "default",
                  disabled: defaultVersionId === null,
                  label: defaultVersionId
                    ? m.exp_resume_default()
                    : `${m.exp_resume_default()} (${m.exp_no_version()})`,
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
              onChange={(v) => setFollow(v === "default")}
            />
          </Form.Field>
        </Form>
      </FormDialog>
      <FormDialog
        open={setting && !archived}
        onClose={() => setSetting(false)}
        title={m.exp_version_settings()}
        okText={m.experiment_save_changes()}
        formId="experiment-version"
        busy={action.busy}
      >
        <Form
          id="experiment-version"
          onSubmit={(e) => {
            e.preventDefault();
            setDialogError(null);
            void action
              .run(
                () =>
                  setExperimentVersionPin({
                    data: { experiment: experiment.id, versionId: pin },
                  }),
                m.experiment_not_saved(),
                { onSuccess: () => setSetting(false) },
              )
              .then((result) => {
                if (!result.ok) setDialogError(errorMessage(result.error));
              });
          }}
        >
          {dialogError ? (
            <Alert
              type="error"
              title={m.experiment_not_saved()}
              description={dialogError}
            />
          ) : null}
          <Form.Field label={m.exp_lock()}>
            <Select
              disabled={action.busy}
              value={pin ?? ""}
              onChange={(v) => setPin(v || null)}
              options={[
                {
                  value: "",
                  label: defaultVersionId
                    ? m.exp_follow_version({
                        version: describeVersion(
                          defaultVersionId,
                          versions,
                          defaultVersionId,
                        ),
                      })
                    : m.exp_follow(),
                },
                ...(experiment.pinnedVersionId &&
                !versions.some((v) => v.id === experiment.pinnedVersionId)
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
                ...versions.map((v) => ({
                  value: v.id,
                  label: describeVersion(v.id, versions, defaultVersionId),
                })),
              ]}
            />
          </Form.Field>
        </Form>
      </FormDialog>
      <ExperimentDialog
        modelFixed={modelFixed}
        models={models}
        experiment={experiment}
        open={editing}
        onClose={() => setEditing(false)}
      />
    </>
  );
}
