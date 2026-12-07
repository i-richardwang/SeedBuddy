import { useState } from "react";

import { m } from "../../paraglide/messages";
import { CopyableCode } from "../../ui/CopyableCode";
import { Flexbox } from "../../ui/kit/Flex";
import { Modal } from "../../ui/kit/Modal";
import { Tabs } from "../../ui/kit/Tabs";
import { Text } from "../../ui/kit/Text";
import {
  detectWorkerPlatform,
  type WorkerPlatform,
  workerInstallCommand,
  workerSetupCommand,
} from "./commands";

export function InstallWorkerDialog({
  packageUrl,
  open,
  onClose,
}: {
  packageUrl: string | null;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={m.worker_install_title()}
      width="wide"
      footer={null}
    >
      <WorkerCommands url={packageUrl} />
    </Modal>
  );
}

export function WorkerCommands({
  url,
  workerId,
}: {
  url: string | null;
  workerId?: string;
}) {
  const [platform, setPlatform] = useState<WorkerPlatform>(() =>
    detectWorkerPlatform(),
  );
  const profile = workerId ?? "my-worker";
  return (
    <Flexbox gap={12}>
      <Tabs
        aria-label={m.worker_platform()}
        activeKey={platform}
        onChange={setPlatform}
        items={(["macOS", "Linux (CUDA)", "Windows"] as const).map((key) => ({
          key,
          label: key,
        }))}
      />
      {url ? (
        <CopyableCode
          value={workerInstallCommand(url, platform)}
          label={m.worker_install_command_label()}
          description={m.worker_install_command_description()}
        />
      ) : (
        <Text size="xs" type="secondary">
          {m.worker_install_unavailable()}
        </Text>
      )}
      <CopyableCode
        value={workerSetupCommand(profile, platform)}
        label={m.worker_enroll_setup_label()}
        description={
          workerId
            ? m.worker_enroll_setup_description()
            : m.worker_setup_example({ name: profile })
        }
      />
      {platform === "macOS" ? (
        <Text size="xs" type="secondary">
          {m.worker_background()}
        </Text>
      ) : (
        <CopyableCode
          value={`seedctl worker run ${profile}`}
          label={m.worker_foreground()}
          description={
            platform === "Windows"
              ? m.worker_keep_terminal()
              : m.worker_systemd()
          }
        />
      )}
    </Flexbox>
  );
}
