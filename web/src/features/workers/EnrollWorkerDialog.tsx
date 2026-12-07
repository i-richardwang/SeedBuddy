import { useState } from "react";

import { resourceIdSchema } from "../../domain/identifiers/schema";
import { createWorker } from "../../functions/workers";
import { m } from "../../paraglide/messages";
import { CopyableCode } from "../../ui/CopyableCode";
import { DialogSession, FormDialog } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Form } from "../../ui/kit/Form";
import { Input } from "../../ui/kit/Input";
import { Text } from "../../ui/kit/Text";
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { RevealOnceDialog } from "../../ui/RevealOnceDialog";
import { readWorkerPackageUrl } from "./commands";
import { WorkerCommands } from "./InstallWorkerDialog";

const FORM_ID = "enroll-worker";

interface Enrollment {
  install: string | null;
  workerId: string;
  token: string;
}

export function EnrollWorkerDialog({
  administers,
  open,
  onClose,
}: {
  administers: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);

  return (
    <>
      <DialogSession open={open}>
        {(afterClose) => (
          <EnrollWorkerSession
            administers={administers}
            open={open}
            onClose={onClose}
            afterClose={afterClose}
            onEnrolled={(next) => {
              onClose();
              setEnrollment(next);
            }}
          />
        )}
      </DialogSession>
      <RevealOnceDialog
        revealed={enrollment}
        width="wide"
        title={m.worker_enroll_ready()}
        hint={m.worker_enroll_shown_once()}
        onClose={() => {
          setEnrollment(null);
        }}
      >
        {({ install, workerId, token }) => (
          <>
            <CopyableCode value={token} label={m.worker_enroll_token_label()} />
            <WorkerCommands url={install} workerId={workerId} />
          </>
        )}
      </RevealOnceDialog>
    </>
  );
}

function EnrollWorkerSession({
  administers,
  open,
  onClose,
  afterClose,
  onEnrolled,
}: {
  administers: boolean;
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
  onEnrolled: (enrollment: Enrollment) => void;
}) {
  const action = useAsyncAction({ report: "inline" });
  const [owner, setOwner] = useState<"shared" | "personal">(
    administers ? "shared" : "personal",
  );
  const description =
    owner === "shared"
      ? m.worker_owner_shared_description()
      : m.worker_owner_personal_description();

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.worker_enroll()}
      okText={m.worker_enroll()}
      formId={FORM_ID}
      busy={action.busy}
    >
      <Form
        id={FORM_ID}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const workerId = String(form.get("workerId") ?? "").trim();
          if (!resourceIdSchema.safeParse(workerId).success) return;
          void action.run(
            async () => {
              // Fetch install command before enrolling so a failure cannot discard the one-time token.
              const install = await readWorkerPackageUrl();
              const result = await createWorker({
                data: {
                  workerId,
                  personal: owner === "personal",
                },
              });
              return {
                install,
                workerId: result.workerId,
                token: result.token,
              };
            },
            m.worker_not_enrolled(),
            { invalidate: false, onSuccess: onEnrolled },
          );
        }}
      >
        {action.error ? <Alert type="error" {...action.error} /> : null}
        {administers ? (
          <Form.Field
            label={m.worker_owner_label()}
            desc={description}
            fieldset
          >
            <ToggleGroup
              aria-label={m.worker_owner_label()}
              value={owner}
              onChange={(next) => {
                setOwner(next);
                action.clearError();
              }}
              options={[
                {
                  value: "shared",
                  label: m.worker_owner_shared(),
                  disabled: action.busy,
                },
                {
                  value: "personal",
                  label: m.worker_owner_personal(),
                  disabled: action.busy,
                },
              ]}
            />
          </Form.Field>
        ) : (
          <Text size="xs" type="secondary">
            {description}
          </Text>
        )}
        <Form.Field
          label={m.name_label({ kind: "thing" })}
          desc={m.worker_enroll_name_description()}
          name="workerId"
          required
          validate={(value) => {
            const text = String(value ?? "").trim();
            if (!text) return m.worker_enroll_name_required();
            if (!resourceIdSchema.safeParse(text).success) {
              return m.worker_enroll_name_invalid();
            }
            return null;
          }}
        >
          <Input
            name="workerId"
            autoComplete="off"
            autoFocus
            disabled={action.busy}
            placeholder={m.worker_enroll_name_placeholder()}
            onChange={action.clearError}
          />
        </Form.Field>
      </Form>
    </FormDialog>
  );
}
