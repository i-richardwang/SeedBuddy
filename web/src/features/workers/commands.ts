import { getWorkerPackagePath } from "../../functions/workers";

export type WorkerPlatform = "macOS" | "Linux (CUDA)" | "Windows";

export function detectWorkerPlatform(platform?: string): WorkerPlatform {
  const raw =
    platform ??
    (typeof navigator === "undefined"
      ? ""
      : (navigator as Navigator & { userAgentData?: { platform?: string } })
          .userAgentData?.platform ||
        navigator.platform ||
        navigator.userAgent);
  const value = raw.toLowerCase();
  if (value.includes("win")) return "Windows";
  if (value.includes("linux")) return "Linux (CUDA)";
  return "macOS";
}

export async function readWorkerPackageUrl(): Promise<string | null> {
  const path = await getWorkerPackagePath();
  return path && new URL(path, window.location.origin).href;
}

export function workerInstallCommand(
  url: string,
  platform: WorkerPlatform,
): string {
  const quote = platform === "Windows" ? '"' : "'";
  const install =
    platform === "macOS"
      ? "uv tool install --reinstall"
      : "uv tool install --reinstall --torch-backend=auto";
  return `${install} ${quote}seedctl[yolo] @ ${url}${quote}`;
}

export function workerSetupCommand(
  workerId: string,
  platform: WorkerPlatform,
): string {
  const options =
    platform === "macOS"
      ? ""
      : platform === "Linux (CUDA)"
        ? " --no-service --device cuda"
        : " --no-service";
  return `seedctl worker setup ${workerId} --server ${window.location.origin}${options}`;
}
