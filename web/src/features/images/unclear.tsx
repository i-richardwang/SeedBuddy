import { createUnclearMark, removeUnclearMark } from "../../functions/images";
import { m } from "../../paraglide/messages";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Form } from "../../ui/kit/Form";
import { Switch } from "../../ui/kit/Switch";
import { Tag } from "../../ui/kit/Tag";
import { WorkbenchSection } from "../../ui/shell/Workbench";

export function UnclearSection({
  digest,
  unclear,
}: {
  digest: string;
  unclear: boolean;
}) {
  const { busy, run } = useAsyncAction();
  const save = async (on: boolean) => {
    const data = { digest };
    await run(async () => {
      if (on) await createUnclearMark({ data });
      else await removeUnclearMark({ data });
    }, m.unclear_not_saved());
  };

  return (
    <WorkbenchSection>
      <Form.Field
        layout="horizontal"
        label={m.unclear_photo()}
        desc={m.unclear_switch_description()}
      >
        <Switch
          size="small"
          checked={unclear}
          disabled={busy}
          onChange={(on) => void save(on)}
        />
      </Form.Field>
    </WorkbenchSection>
  );
}

export function UnclearTag() {
  return (
    <Tag color="warning" size="small">
      {m.unclear_label()}
    </Tag>
  );
}
