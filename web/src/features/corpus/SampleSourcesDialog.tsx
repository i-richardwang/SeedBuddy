import { Beaker } from "lucide-react";

import type { SampleSourceState } from "../../domain/corpus/schema";
import { setModelSampleSource } from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { DialogSession } from "../../ui/FormDialog";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Form } from "../../ui/kit/Form";
import { Modal } from "../../ui/kit/Modal";
import { Switch } from "../../ui/kit/Switch";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";

interface SampleSourcesDialogProps {
  model: string;
  sources: SampleSourceState[];
  open: boolean;
  onClose: () => void;
}

export function SampleSourcesDialog(props: SampleSourcesDialogProps) {
  return (
    <DialogSession open={props.open}>
      {(afterClose) => (
        <SampleSourcesSession {...props} afterClose={afterClose} />
      )}
    </DialogSession>
  );
}

function SampleSourcesSession({
  model,
  sources,
  open,
  onClose,
  afterClose,
}: SampleSourcesDialogProps & { afterClose: () => void }) {
  const { busy, run } = useAsyncAction();
  const turn = (experiment: string, enabled: boolean) =>
    void run(
      () => setModelSampleSource({ data: { model, experiment, enabled } }),
      m.corpus_update_failed(),
      {
        onSuccess: ({ added }) => {
          if (added > 0) toast.success(m.corpus_added_toast({ added }));
        },
      },
    );
  return (
    <Modal
      open={open}
      onClose={onClose}
      afterClose={afterClose}
      title={m.corpus_manage_sources()}
      busy={busy}
      footer={
        <Button onClick={onClose} disabled={busy}>
          {m.ui_close()}
        </Button>
      }
    >
      <Flexbox gap={12}>
        <Text type="secondary">{m.corpus_sources_description()}</Text>
        {sources.length === 0 ? (
          <Empty icon={Beaker} title={m.exp_none_linked()} />
        ) : (
          <Form>
            {sources.map(({ experiment, name, archived, enabled }) => (
              <Form.Field
                key={experiment}
                layout="horizontal"
                label={name}
                desc={archived ? m.exp_archived() : undefined}
              >
                <Switch
                  size="small"
                  checked={enabled}
                  disabled={busy}
                  onChange={(next) => turn(experiment, next)}
                />
              </Form.Field>
            ))}
          </Form>
        )}
      </Flexbox>
    </Modal>
  );
}
