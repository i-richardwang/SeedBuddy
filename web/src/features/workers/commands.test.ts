import { afterEach, beforeEach, expect, test } from "bun:test";

import {
  detectWorkerPlatform,
  workerInstallCommand,
  workerSetupCommand,
} from "./commands";

const originalWindow = globalThis.window;

beforeEach(() => {
  (
    globalThis as unknown as { window: { location: { origin: string } } }
  ).window = { location: { origin: "https://lab.example.com" } };
});

afterEach(() => {
  (globalThis as unknown as { window: typeof originalWindow }).window =
    originalWindow;
});

test("workerSetupCommand omits forced CUDA on Windows while preserving Linux CUDA and macOS service defaults", () => {
  expect(workerSetupCommand("bench-1", "macOS")).toBe(
    "seedctl worker setup bench-1 --server https://lab.example.com",
  );
  expect(workerSetupCommand("bench-1", "Linux (CUDA)")).toBe(
    "seedctl worker setup bench-1 --server https://lab.example.com --no-service --device cuda",
  );
  expect(workerSetupCommand("bench-1", "Windows")).toBe(
    "seedctl worker setup bench-1 --server https://lab.example.com --no-service",
  );
});

test("workerInstallCommand quotes URLs for each shell and uses auto torch backend off macOS", () => {
  expect(workerInstallCommand("https://lab.example.com/pkg.whl", "macOS")).toBe(
    "uv tool install --reinstall 'seedctl[yolo] @ https://lab.example.com/pkg.whl'",
  );
  expect(
    workerInstallCommand("https://lab.example.com/pkg.whl", "Windows"),
  ).toBe(
    'uv tool install --reinstall --torch-backend=auto "seedctl[yolo] @ https://lab.example.com/pkg.whl"',
  );
});

test("detectWorkerPlatform maps client platform hints to worker OS tabs", () => {
  expect(detectWorkerPlatform("Win32")).toBe("Windows");
  expect(detectWorkerPlatform("Linux x86_64")).toBe("Linux (CUDA)");
  expect(detectWorkerPlatform("MacIntel")).toBe("macOS");
  expect(detectWorkerPlatform("")).toBe("macOS");
});
