import { expect, test } from "bun:test";

import {
  hardwareLabel,
  selectPreferredTrainingWorker,
  trainingWorkerWarning,
} from "./fitness";
import type { WorkerHardware } from "./schema";

const hw = (
  accelerator: WorkerHardware["accelerator"],
  gib: number,
): WorkerHardware => ({
  accelerator,
  deviceName: accelerator,
  memoryBytes: gib * 1024 ** 3,
  precision: "fp32",
});

test("guidance uses training input size for tiled and whole-frame recipes", () => {
  for (const [accelerator, threshold, reason] of [
    ["cuda", 10, "low_cuda_memory"],
    ["mps", 14, "low_mps_memory"],
  ] as const) {
    const worker = {
      workerId: "gpu",
      personal: false,
      online: true,
      hardware: hw(accelerator, threshold - 1),
    };
    const warn = (geometry: { imgsz: number; tile?: number }) =>
      trainingWorkerWarning([worker], null, geometry);
    expect(warn({ imgsz: 2048 })).toBe(reason);
    expect(warn({ imgsz: 3200, tile: 800 })).toBe(reason);
    expect(warn({ imgsz: 3072, tile: 640 })).toBeNull();
    expect(warn({ imgsz: 640 })).toBeNull();
    worker.hardware = hw(accelerator, threshold);
    expect(warn({ imgsz: 2048 })).toBeNull();
  }
  expect(hardwareLabel(hw("cuda", 11.9))).toBe("cuda (12 GiB)");
  expect(hardwareLabel({ ...hw("cuda", 0), memoryBytes: null })).toBe("cuda");
});
test("prefer a personal accelerator over shared CPUs but leave shared accelerators on automatic assignment", () => {
  const cpu = {
    workerId: "cpu",
    online: true,
    personal: false,
    hardware: hw("cpu", 32),
  };
  const personal = {
    ...cpu,
    workerId: "mac",
    personal: true,
    hardware: hw("mps", 12),
  };
  const shared = {
    ...personal,
    workerId: "gpu",
    personal: false,
    hardware: hw("cuda", 24),
  };
  expect(
    selectPreferredTrainingWorker([
      cpu,
      personal,
      { ...shared, online: false },
    ]),
  ).toBe("mac");
  expect(selectPreferredTrainingWorker([cpu, personal, shared])).toBeNull();
  const geometry = { imgsz: 2048 };
  expect(trainingWorkerWarning([cpu, personal], null, geometry)).toBe(
    "cpu_only",
  );
  expect(trainingWorkerWarning([cpu, shared], null, geometry)).toBeNull();
  expect(trainingWorkerWarning([cpu, personal], "mac", geometry)).toBe(
    "low_mps_memory",
  );
  expect(
    selectPreferredTrainingWorker([{ ...cpu, hardware: null }, personal]),
  ).toBe("mac");
  expect(trainingWorkerWarning([], null, geometry)).toBeNull();
});
