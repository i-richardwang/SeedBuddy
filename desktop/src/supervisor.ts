import {
  GpuUnavailable,
  type RuntimePackage,
  type WindowsTrainingDevice,
} from "./accelerator";
import { Serial } from "./serial";
import type { Settings } from "./settings";
import { type Enrollment, IncompatibleRuntime } from "./workbench";
import type { WorkerStatus } from "./worker";

export type Phase =
  | { kind: "off" }
  | { kind: "signed-out" }
  | { kind: "unavailable" }
  | { kind: "installing"; cuda: boolean }
  | { kind: "starting" }
  | { kind: "running"; device: WindowsTrainingDevice | null }
  | { kind: "training"; device: WindowsTrainingDevice | null }
  | { kind: "suspended" }
  | { kind: "removed" }
  | { kind: "failed"; detail: string; gpu?: boolean };

export type ServingSettings = Omit<Settings, "server">;

export interface Ports {
  describe(signal: AbortSignal): Promise<RuntimePackage | null>;
  prepareRuntime(
    shipped: RuntimePackage,
    onInstall: () => void,
    signal: AbortSignal,
  ): Promise<WindowsTrainingDevice | null>;
  bindDevice(
    name: string,
    device: WindowsTrainingDevice,
    signal: AbortSignal,
  ): Promise<void>;
  enroll(
    workerName: string,
    signal: AbortSignal,
    expectedOwnerId?: string,
  ): Promise<Enrollment>;
  configure(
    workerName: string,
    token: string,
    device: WindowsTrainingDevice | null,
    signal: AbortSignal,
  ): Promise<void>;
  start(
    workerName: string,
    onStatus: (status: WorkerStatus) => void,
    onExit: (status: WorkerStatus | null) => void,
  ): void;
  /** Resolves only after the Worker exits and onExit has been invoked. */
  stop(): Promise<void>;
  /** Stop admitting new work, finish any active task, then exit normally. */
  drain(): void;
  newWorkerName(): string;
  save(settings: ServingSettings): Promise<void>;
  later(ms: number, task: () => void): () => void;
}

const RETRY_MS = 30_000;
const SLOW_RETRY_MS = 5 * 60_000;

export class Supervisor {
  readonly #ports: Ports;
  readonly #onPhase: (phase: Phase) => void;
  #settings: ServingSettings;
  #phase: Phase;
  #running: { runtimeId: string; draining: boolean; stopping: boolean } | null =
    null;
  // Ephemeral expected owner for an in-flight account switch; never persisted until enrollment succeeds.
  #pendingOwnerId?: string;
  // Token identifying the active enrollment so a retired process cannot revoke newer credentials.
  #enrollment = {};
  // Fencing counter incremented only by external control commands (setServing, switchAccount, close).
  #intent = 0;
  // Fencing counter that invalidates queued exit handlers when control intent or process lifecycle changes.
  #revision = 0;
  #closed = false;
  #closing: Promise<void> | null = null;
  readonly #passes = new Serial();
  #abort = new AbortController();
  #cancelRetry: (() => void) | null = null;

  constructor(
    ports: Ports,
    settings: ServingSettings,
    onPhase: (phase: Phase) => void,
  ) {
    this.#ports = ports;
    this.#settings = settings.enrolled
      ? { ...settings }
      : { ...settings, ownerId: null };
    this.#onPhase = onPhase;
    this.#phase = { kind: settings.serving ? "starting" : "off" };
  }

  get phase(): Phase {
    return this.#phase;
  }

  reconcile(): Promise<void> {
    return this.#passes.run(() => this.#reconcile());
  }

  async setServing(serving: boolean): Promise<void> {
    if (this.#closed || this.#closing !== null) return;
    this.#supersede();
    await Promise.all([this.#save({ serving }), this.reconcile()]);
  }

  /** Re-attempts enrollment after window navigation in case the user signed in. */
  navigated(): void {
    if (
      !this.#closed &&
      this.#closing === null &&
      this.#settings.serving &&
      !this.#settings.enrolled
    )
      void this.reconcile();
  }

  async rememberOwner(ownerId: string): Promise<void> {
    if (this.#closed || this.#closing !== null || !this.#settings.enrolled)
      return;
    await this.#save({ ownerId });
  }

  async switchAccount(ownerId: string): Promise<void> {
    if (this.#closed || this.#closing !== null) return;
    const intent = this.#supersede();
    await this.#passes.run(async () => {
      if (intent !== this.#intent) return;
      await this.#stop();
      if (intent !== this.#intent) return;
      this.#enrollment = {};
      this.#pendingOwnerId = ownerId;
      await this.#save({
        enrolled: false,
        ownerId: null,
        workerName: this.#ports.newWorkerName(),
        serving: true,
      });
      if (intent !== this.#intent) return;
      await this.#reconcile();
    });
  }

  /** Drains the running Worker if a newer runtime is available without blocking #passes. */
  update(): Promise<void> {
    return this.#passes.run(() => this.#update());
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    if (this.#closing !== null) return this.#closing;
    this.#supersede();
    const closing = (async () => {
      try {
        await this.#stop();
        await this.#passes.run(async () => {});
        this.#closed = true;
      } finally {
        this.#closing = null;
      }
    })();
    this.#closing = closing;
    return closing;
  }

  #supersede(): number {
    const intent = ++this.#intent;
    this.#revision++;
    this.#pendingOwnerId = undefined;
    this.#cancelRetry?.();
    this.#cancelRetry = null;
    this.#abort.abort();
    return intent;
  }

  #begin(): AbortSignal {
    this.#abort = new AbortController();
    return this.#abort.signal;
  }

  async #save(change: Partial<ServingSettings>): Promise<void> {
    this.#settings = { ...this.#settings, ...change };
    await this.#ports.save(this.#settings);
  }

  #show(phase: Phase): void {
    if (this.#closed || this.#closing !== null) return;
    this.#phase = phase;
    this.#onPhase(phase);
  }

  #retry(ms: number): void {
    this.#cancelRetry?.();
    this.#cancelRetry = this.#ports.later(ms, () => void this.reconcile());
  }

  async #stop(): Promise<void> {
    this.#revision++;
    const running = this.#running;
    if (running !== null) running.stopping = true;
    await this.#ports.stop();
    if (this.#running === running) this.#running = null;
  }

  async #reconcile(): Promise<void> {
    this.#cancelRetry?.();
    this.#cancelRetry = null;
    if (this.#closed || this.#closing !== null) return;
    const signal = this.#begin();
    try {
      if (!this.#settings.serving) {
        await this.#stop();
        // Skip showing "off" if setServing(true) queued a new pass while stopping.
        signal.throwIfAborted();
        this.#show({ kind: "off" });
        return;
      }
      if (this.#running?.stopping) await this.#stop();
      if (this.#running !== null) return;
      this.#show({ kind: "starting" });
      const shipped = await this.#ports.describe(signal);
      signal.throwIfAborted();
      if (shipped === null) {
        this.#show({ kind: "unavailable" });
        this.#retry(SLOW_RETRY_MS);
        return;
      }
      const device = await this.#ports.prepareRuntime(
        shipped,
        () => {
          this.#show({
            kind: "installing",
            cuda: !!shipped.windows && shipped.windows.backend !== "cpu",
          });
        },
        signal,
      );
      signal.throwIfAborted();
      if (this.#phase.kind === "installing") this.#show({ kind: "starting" });
      if (!this.#settings.enrolled) {
        if (!(await this.#enroll(device, signal))) return;
      } else if (device) {
        await this.#ports.bindDevice(this.#settings.workerName, device, signal);
      }
      signal.throwIfAborted();
      const running = {
        runtimeId: shipped.id,
        draining: false,
        stopping: false,
      };
      const enrollment = this.#enrollment;
      this.#revision++;
      this.#running = running;
      try {
        this.#ports.start(
          this.#settings.workerName,
          (status) => {
            if (this.#running === running && !running.stopping)
              this.#observed(status, device);
          },
          (status) => {
            const persisted =
              status?.state === "unenrolled" && this.#enrollment === enrollment
                ? this.#save({ enrolled: false, ownerId: null })
                : Promise.resolve();
            const current = this.#running === running && !running.stopping;
            if (this.#running === running) this.#running = null;
            const revision = this.#revision;
            void this.#passes.run(async () => {
              await persisted;
              if (current)
                await this.#exited(status, running.draining, revision);
            });
          },
        );
      } catch (error) {
        if (this.#running === running) this.#running = null;
        throw error;
      }
    } catch (error) {
      // Pass was superseded by a newer control action.
      if (signal.aborted) return;
      this.#show({
        kind: "failed",
        ...(error instanceof GpuUnavailable && { gpu: true }),
        detail: error instanceof Error ? error.message : String(error),
      });
      this.#retry(
        error instanceof IncompatibleRuntime ? SLOW_RETRY_MS : RETRY_MS,
      );
    }
  }

  async #enroll(
    device: WindowsTrainingDevice | null,
    signal: AbortSignal,
  ): Promise<boolean> {
    const expectedOwnerId = this.#pendingOwnerId;
    let enrollment = await this.#ports.enroll(
      this.#settings.workerName,
      signal,
      expectedOwnerId,
    );
    signal.throwIfAborted();
    if (enrollment.kind === "taken") {
      await this.#save({ workerName: this.#ports.newWorkerName() });
      signal.throwIfAborted();
      enrollment = await this.#ports.enroll(
        this.#settings.workerName,
        signal,
        expectedOwnerId,
      );
      signal.throwIfAborted();
    }
    if (
      enrollment.kind === "signed-out" ||
      enrollment.kind === "owner-changed"
    ) {
      this.#pendingOwnerId = undefined;
      this.#show({ kind: "signed-out" });
      return false;
    }
    if (enrollment.kind === "taken")
      throw new Error(
        `Another Worker is already named ${this.#settings.workerName}`,
      );
    await this.#ports.configure(
      this.#settings.workerName,
      enrollment.token,
      device,
      signal,
    );
    signal.throwIfAborted();
    this.#enrollment = {};
    this.#pendingOwnerId = undefined;
    await this.#save({
      enrolled: true,
      ownerId: enrollment.ownerId ?? expectedOwnerId ?? null,
    });
    return true;
  }

  async #update(): Promise<void> {
    const running = this.#running;
    if (
      this.#closed ||
      this.#closing !== null ||
      running === null ||
      running.draining ||
      running.stopping
    )
      return;
    const signal = this.#begin();
    const shipped = await this.#ports.describe(signal).catch(() => null);
    if (shipped === null || shipped.id === running.runtimeId) return;
    if (
      signal.aborted ||
      this.#closed ||
      this.#closing !== null ||
      this.#running !== running
    )
      return;
    running.draining = true;
    this.#ports.drain();
  }

  #observed(
    { state }: WorkerStatus,
    device: WindowsTrainingDevice | null,
  ): void {
    if (state === "running" || state === "training")
      this.#show({ kind: state, device });
  }

  async #exited(
    status: WorkerStatus | null,
    drained: boolean,
    revision: number,
  ): Promise<void> {
    if (this.#closed || this.#closing !== null || revision !== this.#revision)
      return;
    if (drained && status?.state === "stopped") {
      await this.#reconcile();
      return;
    }
    switch (status?.state) {
      // Stay disabled until the user explicitly re-enables serving.
      case "unenrolled":
        await this.#save({ serving: false });
        if (
          this.#closed ||
          this.#closing !== null ||
          revision !== this.#revision
        )
          return;
        this.#show({ kind: "removed" });
        return;
      case "suspended":
        this.#show({ kind: "suspended" });
        this.#retry(SLOW_RETRY_MS);
        return;
      // Covers "incompatible" (next reconcile installs the new package) and unexpected exits.
      default:
        this.#show({
          kind: "failed",
          detail: status?.detail ?? "The Worker process ended unexpectedly",
        });
        this.#retry(RETRY_MS);
    }
  }
}
