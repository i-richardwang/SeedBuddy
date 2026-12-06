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
import { FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useNavigateAfterWrite } from "../../ui/hooks/useNavigateAfterWrite";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Form } from "../../ui/kit/Form";
import { Select } from "../../ui/kit/Select";
import { toast } from "../../ui/kit/Toast";
import { ExperimentDialog } from "./ExperimentDialog";
import type { ModelOption } from "./ModelField";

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
  const reopen = (followDefault: boolean) =>
    action.run(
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
    );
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
  if (!archived)
    items.push(
      {
        key: "version",
        icon: Pin,
        label: m.exp_version_settings(),
        onClick: () => {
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
    );
  if (!archived && !hasRecords) {
    items.push({
      key: "delete",
      icon: Trash2,
      danger: true,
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
    });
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
                    version: identifierLabel(experiment.pinnedVersionId ?? ""),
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
        okText={m.save_action()}
        formId="experiment-version"
        busy={action.busy}
      >
        <Form
          id="experiment-version"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(
              () =>
                setExperimentVersionPin({
                  data: { experiment: experiment.id, versionId: pin },
                }),
              m.experiment_not_saved(),
              { onSuccess: () => setSetting(false) },
            );
          }}
        >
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
                        version: identifierLabel(defaultVersionId),
                      })
                    : m.exp_follow(),
                },
                ...(experiment.pinnedVersionId &&
                !versions.some((v) => v.id === experiment.pinnedVersionId)
                  ? [
                      {
                        value: experiment.pinnedVersionId,
                        disabled: true,
                        label: m.exp_pinned_version({
                          version: identifierLabel(experiment.pinnedVersionId),
                        }),
                      },
                    ]
                  : []),
                ...versions.map((v) => ({
                  value: v.id,
                  label: m.exp_pinned_version({
                    version: identifierLabel(v.id),
                  }),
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
