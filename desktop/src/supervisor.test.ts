import { expect, test } from "bun:test";

import type { RuntimePackage, WindowsTrainingDevice } from "./accelerator";
import {
  type Phase,
  type Ports,
  type ServingSettings,
  Supervisor,
} from "./supervisor";
import type { Enrollment, WorkerPackage } from "./workbench";
import type { WorkerStatus } from "./worker";

const manifest: WorkerPackage = {
  id: "new",
  filename: "seedctl.whl",
  digest: "wheel",
  hostProtocol: 2,
  python: "3.13.14",
  requirements: "pillow==12.3.0\n",
};
const SHIPPED = { id: manifest.id, manifest };

function unlessDropped<T>(step: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return Promise.race([
    step,
    new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }),
  ]);
}

class World implements Ports {
  shipped: RuntimePackage | null = SHIPPED;
  device: WindowsTrainingDevice | null = null;
  installedId: string | null = null;
  enrollments: Enrollment[] = [];
  failure: Error | null = null;
  installing: Promise<void> = Promise.resolve();
  reading: Promise<void> = Promise.resolve();
  writing: Promise<void> = Promise.resolve();
  ending: Promise<void> = Promise.resolve();
  leaves = "stopped";
  settings: ServingSettings;
  saves: ServingSettings[] = [];
  expectedOwners: (string | undefined)[] = [];
  did: string[] = [];
  phases: string[] = [];
  retries: { ms: number; task: () => void }[] = [];
  running: {
    onStatus: (status: WorkerStatus) => void;
    onExit: (status: WorkerStatus | null) => void;
  } | null = null;
  readonly supervisor: Supervisor;

  constructor(saved: Partial<ServingSettings> = {}) {
    this.settings = {
      serving: true,
      enrolled: false,
      workerName: "lab-mac",
      ...saved,
    };
    this.supervisor = new Supervisor(this, this.settings, (phase: Phase) =>
      this.phases.push(phase.kind === "failed" ? phase.detail : phase.kind),
    );
  }

  async describe(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.failure) throw this.failure;
    return this.shipped;
  }

  async installed() {
    await this.reading;
    return this.installedId;
  }

  async prepareRuntime(
    shipped: RuntimePackage,
    onInstall: () => void,
    signal: AbortSignal,
  ) {
    const active = await this.installed();
    signal.throwIfAborted();
    if (active === shipped.id) return this.device;
    onInstall();
    this.did.push(`install ${shipped.id}`);
    await unlessDropped(this.installing, signal);
    this.installedId = shipped.id;
    return this.device;
  }

  async enroll(
    workerName: string,
    signal: AbortSignal,
    expectedOwnerId?: string,
  ) {
    signal.throwIfAborted();
    this.did.push(`enroll ${workerName}`);
    this.expectedOwners.push(expectedOwnerId);
    return this.enrollments.shift() ?? { kind: "enrolled", token: "token" };
  }

  async bindDevice(
    name: string,
    device: WindowsTrainingDevice,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.did.push(`bind ${name} ${device.id}`);
  }

  async configure(
    workerName: string,
    token: string,
    device: WindowsTrainingDevice | null,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.did.push(
      `configure ${workerName} ${token}${device ? ` ${device.id}` : ""}`,
    );
  }

  start(
    workerName: string,
    onStatus: (status: WorkerStatus) => void,
    onExit: (status: WorkerStatus | null) => void,
  ) {
    this.did.push(`start ${workerName}`);
    this.running = { onStatus, onExit };
  }

  async exit(state: string | null, detail?: string) {
    const running = this.running;
    this.running = null;
    running?.onExit(state === null ? null : { state, detail });
    await this.settled();
  }

  async stop() {
    this.did.push("stop");
    await this.ending;
    if (this.running) await this.exit(this.leaves);
  }

  drain() {
    this.did.push("drain");
  }

  newWorkerName() {
    return "lab-mac-2";
  }

  async save(settings: ServingSettings) {
    this.settings = settings;
    this.saves.push(settings);
    await this.writing;
  }

  later(ms: number, task: () => void) {
    const retry = { ms, task };
    this.retries.push(retry);
    return () => {
      this.retries = this.retries.filter((other) => other !== retry);
    };
  }

  async settled() {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  }
}

function setUpFromAnOlderPackage(): World {
  const world = new World({ enrolled: true });
  world.shipped = {
    id: "old",
    manifest: { ...manifest, id: "old", requirements: "pillow==12.2.0\n" },
  };
  world.installedId = "old";
  return world;
}

function setUp(): World {
  const world = new World({ enrolled: true });
  world.installedId = SHIPPED.id;
  return world;
}

test("a computer new to a workbench installs, enrolls and serves", async () => {
  const world = new World();

  await world.supervisor.reconcile();
  world.running?.onStatus({ state: "running" });

  expect(world.did).toEqual([
    "install new",
    "enroll lab-mac",
    "configure lab-mac token",
    "start lab-mac",
  ]);
  expect(world.phases).toEqual([
    "starting",
    "installing",
    "starting",
    "running",
  ]);
  expect(world.settings.enrolled).toBe(true);
});

test("a computer already set up only starts", async () => {
  const world = setUp();

  await world.supervisor.reconcile();
  await world.supervisor.reconcile();

  expect(world.did).toEqual(["start lab-mac"]);
});

test("with nobody signed in, it waits for a sign-in", async () => {
  const world = new World();
  world.enrollments = [{ kind: "signed-out" }];

  await world.supervisor.reconcile();
  expect(world.supervisor.phase).toEqual({ kind: "signed-out" });
  expect(world.running).toBeNull();
  expect(world.retries).toEqual([]);

  world.supervisor.navigated();
  await world.settled();

  expect(world.supervisor.phase).toEqual({ kind: "starting" });
});

test("a name another Worker holds is given up for another", async () => {
  const world = new World();
  world.enrollments = [{ kind: "taken" }];

  await world.supervisor.reconcile();

  expect(world.did).toContain("configure lab-mac-2 token");
  expect(world.settings.workerName).toBe("lab-mac-2");
});

test("a second name taken as well is a failure, tried again", async () => {
  const world = new World();
  world.enrollments = [{ kind: "taken" }, { kind: "taken" }];

  await world.supervisor.reconcile();

  expect(world.supervisor.phase).toEqual({
    kind: "failed",
    detail: "Another Worker is already named lab-mac-2",
  });
  expect(world.running).toBeNull();
  expect(world.retries).toHaveLength(1);
});

test("a workbench that ships no package is asked again later", async () => {
  const world = new World();
  world.shipped = null;

  await world.supervisor.reconcile();

  expect(world.supervisor.phase).toEqual({ kind: "unavailable" });
  expect(world.did).toEqual([]);
  expect(world.retries).toHaveLength(1);
});

test("a step that fails is shown and tried again", async () => {
  const world = new World();
  world.failure = new Error("The workbench is unreachable");

  await world.supervisor.reconcile();
  expect(world.phases).toEqual(["starting", "The workbench is unreachable"]);

  world.failure = null;
  world.retries[0]?.task();
  await world.settled();

  expect(world.supervisor.phase).toEqual({ kind: "starting" });
  expect(world.retries).toEqual([]);
});

test("turning serving off stops the Worker, and on starts it again", async () => {
  const world = new World();
  await world.supervisor.reconcile();

  await world.supervisor.setServing(false);
  expect(world.running).toBeNull();
  expect(world.supervisor.phase).toEqual({ kind: "off" });
  expect(world.settings.serving).toBe(false);

  await world.supervisor.setServing(true);
  expect(world.running).not.toBeNull();
});

test("turning serving off drops an install under way", async () => {
  const world = new World();
  world.installing = new Promise(() => {});
  const pass = world.supervisor.reconcile();
  await world.settled();

  await world.supervisor.setServing(false);
  await pass;

  expect(world.did).toEqual(["install new", "stop"]);
  expect(world.supervisor.phase).toEqual({ kind: "off" });
  expect(world.retries).toEqual([]);
});

test("turning serving off during a step no signal drops starts no Worker", async () => {
  const world = setUp();
  const read = Promise.withResolvers<void>();
  world.reading = read.promise;
  void world.supervisor.reconcile();
  await world.settled();

  const written = Promise.withResolvers<void>();
  world.writing = written.promise;
  const off = world.supervisor.setServing(false);
  await world.settled();
  read.resolve();
  await world.settled();
  expect(world.did).toEqual(["stop"]);

  written.resolve();
  await off;
  expect(world.did).toEqual(["stop"]);
  expect(world.phases).toEqual(["starting", "off"]);
});

test("serving turned on again while the process ends is not shown as off", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  const ended = Promise.withResolvers<void>();
  world.ending = ended.promise;
  world.did = [];
  world.phases = [];

  const off = world.supervisor.setServing(false);
  await world.settled();
  const on = world.supervisor.setServing(true);
  await world.settled();
  ended.resolve();
  await Promise.all([off, on]);

  expect(world.did).toEqual(["stop", "start lab-mac"]);
  expect(world.phases).toEqual(["starting"]);
});

test("a failed process exit during a requested stop does not restart serving", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  world.running?.onStatus({ state: "training" });
  world.leaves = "training";

  await world.supervisor.setServing(false);

  expect(world.supervisor.phase).toEqual({ kind: "off" });
  expect(world.retries).toEqual([]);
});

test("a Worker removed in the workbench stays out until serving is turned on again", async () => {
  const world = new World();
  await world.supervisor.reconcile();
  world.did = [];

  await world.exit("unenrolled");
  expect(world.supervisor.phase).toEqual({ kind: "removed" });
  expect(world.settings).toMatchObject({ serving: false, enrolled: false });
  expect(world.did).toEqual([]);
  expect(world.retries).toEqual([]);

  await world.supervisor.setServing(true);
  expect(world.did).toEqual([
    "enroll lab-mac",
    "configure lab-mac token",
    "start lab-mac",
  ]);
});

test("a suspended account's Worker waits before it tries again", async () => {
  const world = new World();
  await world.supervisor.reconcile();

  await world.exit("suspended");

  expect(world.supervisor.phase).toEqual({ kind: "suspended" });
  expect(world.running).toBeNull();
  expect(world.retries).toHaveLength(1);
});

test("a Worker that ends on its own is shown as failed and started again", async () => {
  const world = new World();
  await world.supervisor.reconcile();

  await world.exit("failed", "The model could not be loaded");
  expect(world.supervisor.phase).toEqual({
    kind: "failed",
    detail: "The model could not be loaded",
  });
  expect(world.running).toBeNull();

  world.retries[0]?.task();
  await world.settled();
  expect(world.running).not.toBeNull();
});

test("a Worker that ends without saying how is tried again too", async () => {
  const world = new World();
  await world.supervisor.reconcile();

  await world.exit(null);

  expect(world.supervisor.phase).toEqual({
    kind: "failed",
    detail: "The Worker process ended unexpectedly",
  });
  expect(world.retries).toHaveLength(1);
});

test("a Worker of another protocol revision is replaced by the package shipped now", async () => {
  const world = setUpFromAnOlderPackage();
  await world.supervisor.reconcile();
  world.shipped = SHIPPED;
  world.did = [];

  await world.exit("incompatible", "Install the package the workbench ships");
  world.retries[0]?.task();
  await world.settled();

  expect(world.did).toEqual(["install new", "start lab-mac"]);
});

test("dependency-only updates wait for the Worker to finish, regardless of stale displayed status", async () => {
  const world = setUpFromAnOlderPackage();
  await world.supervisor.reconcile();
  world.running?.onStatus({ state: "running" });
  world.shipped = SHIPPED;
  world.did = [];

  await world.supervisor.update();

  expect(world.did).toEqual(["drain"]);
  expect(world.installedId).toBe("old");
  // The real process can already be training before its next status poll.
  await world.exit("stopped");
  expect(world.did).toEqual(["drain", "install new", "start lab-mac"]);
});

test("a workbench that does not answer the check leaves the Worker serving", async () => {
  const world = setUpFromAnOlderPackage();
  await world.supervisor.reconcile();
  world.running?.onStatus({ state: "running" });
  world.failure = new Error("The workbench is unreachable");
  world.did = [];

  await world.supervisor.update();

  expect(world.did).toEqual([]);
  expect(world.supervisor.phase).toEqual({ kind: "running", device: null });
});

test("a training run is never interrupted to install a new package", async () => {
  const world = setUpFromAnOlderPackage();
  await world.supervisor.reconcile();
  world.running?.onStatus({ state: "training" });
  world.shipped = SHIPPED;
  world.did = [];

  await world.supervisor.update();

  expect(world.did).toEqual(["drain"]);
  expect(world.supervisor.phase).toEqual({ kind: "training", device: null });
  await world.supervisor.setServing(false);
  expect(world.running).toBeNull();
  expect(world.installedId).toBe("old");
});

test("a run that begins while the workbench is asked is not interrupted", async () => {
  const world = setUpFromAnOlderPackage();
  await world.supervisor.reconcile();
  world.running?.onStatus({ state: "running" });
  world.shipped = SHIPPED;
  world.did = [];
  const describe = world.describe.bind(world);
  world.describe = async (signal) => {
    world.running?.onStatus({ state: "training" });
    return describe(signal);
  };

  await world.supervisor.update();

  expect(world.did).toEqual(["drain"]);
});

test("login navigation while an earlier enrollment is pending is reconciled", async () => {
  const world = new World();
  const first = Promise.withResolvers<Enrollment>();
  const original = world.enroll.bind(world);
  let asked = 0;
  world.enroll = (name, signal) =>
    ++asked === 1 ? first.promise : original(name, signal);
  const starting = world.supervisor.reconcile();
  await world.settled();
  world.supervisor.navigated();
  first.resolve({ kind: "signed-out" });
  await starting;
  await world.settled();
  expect(world.settings.enrolled).toBe(true);
  expect(world.running).not.toBeNull();
});

test("closing stops the Worker and leaves it stopped", async () => {
  const world = new World();
  await world.supervisor.reconcile();

  await world.supervisor.close();
  await world.supervisor.reconcile();

  expect(world.running).toBeNull();
  expect(world.retries).toEqual([]);
});

test("a closed supervisor changes no setting", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  await world.supervisor.close();

  await world.supervisor.setServing(false);

  expect(world.settings.serving).toBe(true);
  expect(world.did).toEqual(["start lab-mac", "stop"]);
});

test("closing drops an install under way and does nothing after", async () => {
  const world = new World();
  world.installing = new Promise(() => {});
  const pass = world.supervisor.reconcile();
  await world.settled();

  await world.supervisor.close();
  await pass;

  expect(world.did).toEqual(["install new", "stop"]);
  expect(world.settings.enrolled).toBe(false);
  expect(world.running).toBeNull();
  expect(world.retries).toEqual([]);
  expect(world.phases).toEqual(["starting", "installing"]);
});

test("closing during a step no signal drops starts no Worker", async () => {
  const world = setUp();
  const read = Promise.withResolvers<void>();
  world.reading = read.promise;
  void world.supervisor.reconcile();
  await world.settled();

  const closing = world.supervisor.close();
  await world.settled();
  read.resolve();
  await closing;

  expect(world.did).toEqual(["stop"]);
  expect(world.phases).toEqual(["starting"]);
});

test("a later stop supersedes display decisions, not credential revocation", async () => {
  for (const terminal of ["failed", "unenrolled"]) {
    const world = setUp();
    await world.supervisor.reconcile();
    const read = Promise.withResolvers<void>();
    const describe = world.describe.bind(world);
    world.describe = async (signal) => {
      await read.promise;
      return describe(signal);
    };
    const update = world.supervisor.update();
    await world.settled();
    const stopped = world.supervisor.setServing(false);
    await world.exit(terminal, "old process ended");
    read.resolve();
    await Promise.all([update, stopped]);
    await world.settled();
    expect(world.supervisor.phase).toEqual({ kind: "off" });
    expect(world.settings).toMatchObject({
      serving: false,
      enrolled: terminal !== "unenrolled",
    });
    expect(world.retries).toEqual([]);
    await world.supervisor.setServing(true);
    expect(world.settings).toMatchObject({ serving: true, enrolled: true });
    expect(world.did.filter((action) => action.startsWith("enroll "))).toEqual(
      terminal === "unenrolled" ? ["enroll lab-mac"] : [],
    );
  }
});

test("a retired process cannot revoke replacement credentials", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  const retired = world.running;
  if (retired === null) throw new Error("Worker did not start");
  await world.exit("unenrolled");
  await world.supervisor.setServing(true);
  retired.onExit({ state: "unenrolled" });
  await world.settled();
  expect(world.settings).toMatchObject({ serving: true, enrolled: true });
  expect(world.running).not.toBeNull();
});

test("a failed stop keeps ownership and prevents a replacement until cleanup succeeds", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  const stop = world.stop.bind(world);
  world.stop = async () => {
    throw new Error("cleanup pending");
  };
  await world.supervisor.setServing(false);
  await world.supervisor.setServing(true);
  expect(world.did).toEqual(["start lab-mac"]);
  expect(world.supervisor.phase).toEqual({
    kind: "failed",
    detail: "cleanup pending",
  });
  world.stop = stop;
  await world.supervisor.reconcile();
  expect(world.did).toEqual(["start lab-mac", "stop", "start lab-mac"]);
});

test("new and enrolled Workers train and report status with the device selected for that launch", async () => {
  const world = new World();
  world.device = { id: "cuda:1", name: "NVIDIA RTX 4060" };
  await world.supervisor.reconcile();
  expect(world.did).toEqual([
    "install new",
    "enroll lab-mac",
    "configure lab-mac token cuda:1",
    "start lab-mac",
  ]);
  world.running?.onStatus({ state: "training" });
  expect(world.supervisor.phase).toEqual({
    kind: "training",
    device: world.device,
  });
  await world.supervisor.setServing(false);
  world.device = { id: "cuda:0", name: "NVIDIA RTX 4060" };
  world.did = [];
  await world.supervisor.setServing(true);
  expect(world.did).toEqual(["bind lab-mac cuda:0", "start lab-mac"]);
  world.running?.onStatus({ state: "running" });
  expect(world.supervisor.phase).toEqual({
    kind: "running",
    device: world.device,
  });
});

test("changing accounts stops the old process and enrolls a fresh name", async () => {
  const world = new World({ enrolled: true, ownerId: "old" });
  await world.supervisor.reconcile();
  world.did = [];
  world.expectedOwners = [];
  const originalEnroll = world.enroll.bind(world);
  let ownerDuringEnroll: string | null | undefined = "unset";
  world.enroll = async (name, signal, expectedOwnerId) => {
    ownerDuringEnroll = world.settings.ownerId;
    return originalEnroll(name, signal, expectedOwnerId);
  };
  world.enrollments.push({
    kind: "enrolled",
    token: "new-token",
    ownerId: "new",
  });
  await world.supervisor.switchAccount("new");
  expect(ownerDuringEnroll).toBeNull();
  expect(world.expectedOwners).toEqual(["new"]);
  expect(world.did).toEqual([
    "stop",
    "enroll lab-mac-2",
    "configure lab-mac-2 new-token",
    "start lab-mac-2",
  ]);
  expect(world.settings).toMatchObject({
    workerName: "lab-mac-2",
    ownerId: "new",
    enrolled: true,
  });
});

test("412 owner-changed during switchAccount clears ephemeral owner and never wedges", async () => {
  const world = new World({ enrolled: true, ownerId: "alice" });
  world.installedId = SHIPPED.id;
  await world.supervisor.reconcile();
  world.did = [];
  world.expectedOwners = [];
  world.enrollments = [
    { kind: "owner-changed" },
    { kind: "enrolled", token: "carol-token", ownerId: "carol" },
  ];

  await world.supervisor.switchAccount("bob");
  expect(world.expectedOwners).toEqual(["bob"]);
  expect(world.supervisor.phase).toEqual({ kind: "signed-out" });
  expect(world.settings).toMatchObject({
    workerName: "lab-mac-2",
    ownerId: null,
    enrolled: false,
    serving: true,
  });
  expect(world.running).toBeNull();
  expect(world.retries).toEqual([]);

  world.supervisor.navigated();
  await world.settled();
  expect(world.expectedOwners).toEqual(["bob", undefined]);
  expect(world.settings).toMatchObject({
    workerName: "lab-mac-2",
    ownerId: "carol",
    enrolled: true,
    serving: true,
  });
  expect(world.running).not.toBeNull();
});

test("401 signed-out during switchAccount clears ephemeral owner for subsequent sign-in", async () => {
  const world = new World({ enrolled: true, ownerId: "alice" });
  world.installedId = SHIPPED.id;
  await world.supervisor.reconcile();
  world.expectedOwners = [];
  world.enrollments = [
    { kind: "signed-out" },
    { kind: "enrolled", token: "carol-token", ownerId: "carol" },
  ];

  await world.supervisor.switchAccount("bob");
  expect(world.expectedOwners).toEqual(["bob"]);
  expect(world.supervisor.phase).toEqual({ kind: "signed-out" });
  expect(world.settings).toMatchObject({ ownerId: null, enrolled: false });

  await world.supervisor.reconcile();
  expect(world.expectedOwners).toEqual(["bob", undefined]);
  expect(world.settings).toMatchObject({ ownerId: "carol", enrolled: true });
});

test("stale ownerId on unenrolled settings is never sent as X-Expected-Owner", async () => {
  const world = new World({ enrolled: false, ownerId: "stale-alice" });
  world.installedId = SHIPPED.id;

  await world.supervisor.reconcile();

  expect(world.expectedOwners).toEqual([undefined]);
  expect(world.settings).toMatchObject({ enrolled: true, ownerId: null });
});

test("setServing(false) while switchAccount awaits stop wins and keeps worker off", async () => {
  const world = new World({ enrolled: true, ownerId: "alice" });
  world.installedId = SHIPPED.id;
  await world.supervisor.reconcile();
  const stopEntered = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const originalStop = world.stop.bind(world);
  world.stop = async () => {
    stopEntered.resolve();
    return originalStop();
  };
  world.ending = ended.promise;
  world.did = [];

  const switching = world.supervisor.switchAccount("bob");
  await stopEntered.promise;
  const off = world.supervisor.setServing(false);
  await world.settled();
  ended.resolve();
  await Promise.all([switching, off]);

  expect(world.supervisor.phase).toEqual({ kind: "off" });
  expect(world.running).toBeNull();
  expect(world.settings).toMatchObject({
    serving: false,
    enrolled: true,
    ownerId: "alice",
    workerName: "lab-mac",
  });
  expect(world.did).toEqual(["stop", "stop"]);
  expect(world.expectedOwners).toEqual([]);
});

test("setServing(false) while switchAccount awaits save keeps worker off and clears pending owner", async () => {
  const world = new World({ enrolled: true, ownerId: "alice" });
  world.installedId = SHIPPED.id;
  await world.supervisor.reconcile();
  const saveEntered = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  const originalSave = world.save.bind(world);
  world.save = async (settings) => {
    saveEntered.resolve();
    return originalSave(settings);
  };
  world.writing = written.promise;
  world.did = [];

  const switching = world.supervisor.switchAccount("bob");
  await saveEntered.promise;
  const off = world.supervisor.setServing(false);
  await world.settled();
  written.resolve();
  await Promise.all([switching, off]);

  expect(world.supervisor.phase).toEqual({ kind: "off" });
  expect(world.running).toBeNull();
  expect(world.settings).toMatchObject({
    serving: false,
    enrolled: false,
    ownerId: null,
  });
  expect(world.expectedOwners).toEqual([]);

  await world.supervisor.setServing(true);
  expect(world.expectedOwners).toEqual([undefined]);
  expect(world.running).not.toBeNull();
});

test("close() while switchAccount awaits stop does not save settings or restart", async () => {
  const world = new World({ enrolled: true, ownerId: "alice" });
  world.installedId = SHIPPED.id;
  await world.supervisor.reconcile();
  const stopEntered = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const originalStop = world.stop.bind(world);
  world.stop = async () => {
    stopEntered.resolve();
    return originalStop();
  };
  world.ending = ended.promise;
  world.did = [];
  world.saves = [];

  const switching = world.supervisor.switchAccount("bob");
  await stopEntered.promise;
  const closing = world.supervisor.close();
  await world.settled();
  ended.resolve();
  await Promise.all([switching, closing]);

  expect(world.saves).toEqual([]);
  expect(world.settings).toMatchObject({
    serving: true,
    enrolled: true,
    ownerId: "alice",
    workerName: "lab-mac",
  });
  expect(world.running).toBeNull();
  expect(world.did).toEqual(["stop", "stop"]);
  expect(world.expectedOwners).toEqual([]);
});

test("a newer switchAccount supersedes an earlier switchAccount awaiting stop", async () => {
  const world = new World({ enrolled: true, ownerId: "alice" });
  world.installedId = SHIPPED.id;
  await world.supervisor.reconcile();
  const stopEntered = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const originalStop = world.stop.bind(world);
  world.stop = async () => {
    stopEntered.resolve();
    return originalStop();
  };
  world.ending = ended.promise;
  world.expectedOwners = [];
  world.enrollments = [
    { kind: "enrolled", token: "carol-token", ownerId: "carol" },
  ];

  const first = world.supervisor.switchAccount("bob");
  await stopEntered.promise;
  const second = world.supervisor.switchAccount("carol");
  await world.settled();
  ended.resolve();
  await Promise.all([first, second]);

  expect(world.expectedOwners).toEqual(["carol"]);
  expect(world.settings).toMatchObject({
    enrolled: true,
    ownerId: "carol",
    serving: true,
  });
  expect(world.running).not.toBeNull();
});

test("rememberOwner ignores unenrolled or closed supervisors", async () => {
  const unenrolled = new World({ enrolled: false });
  await unenrolled.supervisor.rememberOwner("alice");
  expect(unenrolled.saves).toEqual([]);

  const closed = new World({ enrolled: true });
  closed.installedId = SHIPPED.id;
  await closed.supervisor.reconcile();
  await closed.supervisor.close();
  closed.saves = [];
  await closed.supervisor.rememberOwner("alice");
  expect(closed.saves).toEqual([]);
});

test("while close() awaits stop(), mutations and restarts are ignored", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  const stopEntered = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const originalStop = world.stop.bind(world);
  world.stop = async () => {
    stopEntered.resolve();
    return originalStop();
  };
  world.ending = ended.promise;
  world.did = [];
  world.saves = [];

  const closing = world.supervisor.close();
  await stopEntered.promise;
  await world.supervisor.setServing(false);
  await world.supervisor.switchAccount("bob");
  await world.supervisor.rememberOwner("alice");
  world.supervisor.navigated();
  await world.supervisor.reconcile();
  ended.resolve();
  await closing;

  expect(world.did).toEqual(["stop"]);
  expect(world.saves).toEqual([]);
  expect(world.running).toBeNull();
});

test("if stop() rejects during close(), the supervisor is not wedged and can recover or retry close()", async () => {
  const world = setUp();
  await world.supervisor.reconcile();
  const realStop = world.stop.bind(world);
  world.stop = async () => {
    world.did.push("stop-fail");
    throw new Error("Worker cleanup is still in progress");
  };
  world.did = [];

  await expect(world.supervisor.close()).rejects.toThrow(
    "Worker cleanup is still in progress",
  );
  expect(world.did).toEqual(["stop-fail"]);

  // Once cleanup succeeds, the supervisor is still controllable and close() can be retried.
  world.stop = realStop;
  await world.supervisor.reconcile();
  expect(world.running).not.toBeNull();

  await world.supervisor.setServing(false);
  expect(world.supervisor.phase).toEqual({ kind: "off" });

  await world.supervisor.close();
  await world.supervisor.setServing(true);
  expect(world.supervisor.phase).toEqual({ kind: "off" });
  expect(world.running).toBeNull();
});
