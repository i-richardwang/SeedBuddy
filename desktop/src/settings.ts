import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Settings {
  server: string | null;
  ownerId?: string | null;
  workerName: string;
  enrolled: boolean;
  serving: boolean;
}

function isSettings(value: unknown): value is Settings {
  if (typeof value !== "object" || value === null) return false;
  const { server, ownerId, workerName, enrolled, serving } = value as Record<
    string,
    unknown
  >;
  return (
    (server === null || typeof server === "string") &&
    (ownerId == null || typeof ownerId === "string") &&
    typeof workerName === "string" &&
    typeof enrolled === "boolean" &&
    typeof serving === "boolean"
  );
}

export async function readSettings(
  file: string,
  initial: () => Settings,
): Promise<Settings> {
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return initial();
  try {
    const value: unknown = JSON.parse(text);
    return isSettings(value) ? value : initial();
  } catch {
    return initial();
  }
}

export async function writeSettings(
  file: string,
  settings: Settings,
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.partial`;
  await writeFile(partial, `${JSON.stringify(settings, null, 2)}\n`);
  await rename(partial, file);
}
