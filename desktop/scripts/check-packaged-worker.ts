import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { bindTrainingDevice, resolveRuntimePackage } from "../src/accelerator";
import { resource } from "../src/resources";
import { Runtime } from "../src/runtime";
import type { WorkerPackage } from "../src/workbench";
import { HostedWorker, type WorkerStatus } from "../src/worker";

const [wheelDir] = process.argv.slice(2);
const manifest = await Bun.file(path.join(wheelDir, "runtime.json")).json();
const shipped: WorkerPackage = { ...manifest, id: manifest.digest };
const home = await mkdtemp(path.join(tmpdir(), "SeedBuddy Worker "));
const runtime = new Runtime(path.join(home, "runtime"), resource("uv.exe"));
const workerHome = path.join(home, "worker");
const worker = new HostedWorker(() => runtime.seedctl, workerHome);
let receivedHeartbeat = false;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (request.headers.get("Authorization") !== "Bearer test-token")
      return new Response(null, { status: 401 });
    const { pathname } = new URL(request.url);
    if (pathname === "/api/worker/ready")
      return Response.json({ workerId: "smoke" });
    if (request.method === "POST" && pathname === "/api/worker/heartbeat") {
      receivedHeartbeat = true;
      const { activeWork, ...report } = (await request.json()) as {
        activeWork?: unknown;
      };
      const at = Date.now();
      return Response.json({
        ...report,
        workerId: "smoke",
        sessionId: request.headers.get("SeedBuddy-Worker-Session"),
        lastSeenAt: new Date(at).toISOString(),
        leaseExpiresAt: new Date(at + 180_000).toISOString(),
        serverTime: new Date(at).toISOString(),
        activeWorkHeld: activeWork ? false : null,
      });
    }
    // Revoke enrollment on the first work request after the Worker is online.
    return new Response(null, { status: 401 });
  },
});
try {
  const wheel = await Bun.file(path.join(wheelDir, shipped.filename)).bytes();
  const signal = AbortSignal.timeout(10 * 60_000);
  const target = await resolveRuntimePackage(shipped, signal);
  const root = path.join(
    home,
    "runtime",
    `${process.platform}-${process.arch}`,
  );
  const previous = path.join(root, "releases", shipped.id);
  assert.ok(target.windows);
  await mkdir(previous, { recursive: true });
  await writeFile(path.join(previous, "marker"), "previous runtime");
  await writeFile(path.join(root, "active-runtime"), shipped.id);
  const device = await runtime.prepare(target, async () => wheel, signal);
  assert.ok(device);
  assert.equal(await runtime.installed(), target.id);
  assert.equal(
    await readFile(path.join(previous, "marker"), "utf8"),
    "previous runtime",
  );

  const name = "smoke";
  await worker.configure(
    name,
    server.url.origin,
    "test-token",
    device.id,
    signal,
  );
  const configFile = path.join(workerHome, "profiles", name, "config.toml");
  const settings = await readFile(configFile, "utf8");
  const configuredDevice = `device = "${device.id}"`;
  assert.ok(settings.includes(configuredDevice));
  await writeFile(
    configFile,
    settings.replace(configuredDevice, 'device = "cuda:99"'),
  );
  await bindTrainingDevice(runtime.seedctl, workerHome, name, device, signal);
  assert.equal(await readFile(configFile, "utf8"), settings);

  const exit = Promise.withResolvers<WorkerStatus | null>();
  worker.start(name, () => {}, exit.resolve);
  const deadline = AbortSignal.timeout(60_000);
  deadline.addEventListener("abort", () => exit.reject(deadline.reason), {
    once: true,
  });
  const status = await exit.promise;
  assert.equal(status?.state, "unenrolled", status?.detail);
  assert.ok(receivedHeartbeat, "The enrolled Worker did not heartbeat");
} finally {
  server.stop(true);
  await worker.stop();
  await rm(home, { recursive: true, force: true });
}
