import { randomBytes } from "node:crypto";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";

import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  powerSaveBlocker,
  session,
  shell,
  Tray,
} from "electron";

import { bindTrainingDevice, resolveRuntimePackage } from "./accelerator";
import { messages } from "./messages";
import { destination, opensInBrowser } from "./navigation";
import { finishBeforeQuit } from "./quit";
import { newerRelease, type Release } from "./release";
import { resource } from "./resources";
import { Runtime } from "./runtime";
import { Serial } from "./serial";
import { readSettings, type Settings, writeSettings } from "./settings";
import { type Phase, Supervisor } from "./supervisor";
import {
  answers,
  describePackage,
  downloadPackage,
  enroll,
  type Fetch,
  parseServer,
  personalWorkerStatus,
} from "./workbench";
import { HostedWorker, workerNameFor } from "./worker";

const UPDATE_CHECK_MS = 15 * 60_000;
const RELEASE_CHECK_MS = 24 * 60 * 60_000;
// Chromium ERR_ABORTED: navigation was superseded by another load, not a failure.
const ERR_ABORTED = -3;
const PERMITTED = new Set(["clipboard-sanitized-write"]);

const connectPage = path.join(import.meta.dirname, "connect.html");
const data = app.getPath("userData");
const settingsFile = path.join(data, "settings.json");
const failureFile = path.join(data, "failure.log");
const WORKER_PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const workerLogFile = (workerName: string) =>
  path.join(data, "worker", "profiles", workerName, "worker.log");
const uv = resource(process.platform === "win32" ? "uv.exe" : "uv");
const text = messages(app.getLocale());
const sessionFetch: Fetch = (url, init) =>
  session.defaultSession.fetch(url, init);

const newWorkerName = () =>
  workerNameFor(hostname(), randomBytes(2).toString("hex"));

let settings = await readSettings(settingsFile, () => ({
  server: null,
  workerName: newWorkerName(),
  enrolled: false,
  serving: true,
}));
let supervisor: Supervisor | null = null;
let window: BrowserWindow | null = null;
let awake: number | null = null;
let release: Release | null = null;
const writes = new Serial();
const connections = new Serial();
let lastUrl: string | null = null;
let addressAttempt = 0;
const prompted = new Set<string>();
let checkingOwner = false;
let checkRequested = false;
let acceptingConnections = true;

function record(detail: string): void {
  appendFile(failureFile, `${new Date().toISOString()}\n${detail}\n`).catch(
    () => {},
  );
}

function save(change: Partial<Settings>): Promise<void> {
  settings = { ...settings, ...change };
  const changed = settings;
  return writes
    .run(() => writeSettings(settingsFile, changed))
    .catch((error: Error) =>
      record(`The settings could not be saved: ${error.message}`),
    );
}

const tray = new Tray(
  process.platform === "win32"
    ? nativeImage
        .createFromPath(path.join(import.meta.dirname, "icon.png"))
        .resize({ width: 32 })
    : nativeImage.createFromPath(
        path.join(import.meta.dirname, "trayTemplate.png"),
      ),
);

function showMenu(): void {
  const offered = release;
  const phase = supervisor?.phase;
  const status = phase ? text.phase(phase) : text.noWorkbench;
  const device =
    phase?.kind === "running" || phase?.kind === "training"
      ? phase.device
      : null;
  tray.setToolTip(status);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      ...(settings.server && settings.enrolled
        ? [{ label: text.worker(settings.workerName), enabled: false }]
        : []),
      ...(phase &&
      ["failed", "unavailable", "suspended", "signed-out"].includes(phase.kind)
        ? [{ label: text.retryNow, click: () => void supervisor?.reconcile() }]
        : []),
      {
        label: text.logs,
        click: () =>
          void openLogs().catch((error) =>
            dialog.showErrorBox(
              text.logs,
              error instanceof Error ? error.message : String(error),
            ),
          ),
      },
      ...(settings.server !== null
        ? [
            {
              label: text.workerLogs,
              click: () =>
                void openWorkerLogs().catch((error) =>
                  dialog.showErrorBox(
                    text.workerLogs,
                    error instanceof Error ? error.message : String(error),
                  ),
                ),
            },
          ]
        : []),
      ...(device ? [{ label: text.device(device), enabled: false }] : []),
      { type: "separator" },
      {
        label: text.serve,
        type: "checkbox",
        checked: settings.serving,
        enabled: supervisor !== null,
        click: ({ checked }) => void supervisor?.setServing(checked),
      },
      { type: "separator" },
      { label: text.open, click: showWindow },
      {
        label: text.changeWorkbench,
        enabled: settings.server !== null,
        click: () => void changeWorkbench(),
      },
      { type: "separator" },
      ...(offered === null
        ? []
        : [
            {
              label: text.download(offered.version),
              click: () => void shell.openExternal(offered.page),
            },
          ]),
      { label: text.quit, role: "quit" },
    ]),
  );
}

async function openLogs(): Promise<void> {
  await mkdir(data, { recursive: true });
  await appendFile(failureFile, "");
  const error = await shell.openPath(failureFile);
  if (error) throw new Error(error);
}

async function openWorkerLogs(): Promise<void> {
  if (!WORKER_PROFILE_NAME.test(settings.workerName))
    throw new Error(text.workerLogMissing);
  const file = workerLogFile(settings.workerName);
  const exists = await stat(file).then(
    (info) => info.isFile(),
    () => false,
  );
  if (!exists) throw new Error(text.workerLogMissing);
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
}

// Collapse navigation bursts, including those that arrive while a check or its prompt is open.
function scheduleOwnerCheck(): void {
  checkRequested = true;
  if (checkingOwner) return;
  checkingOwner = true;
  setTimeout(async () => {
    checkRequested = false;
    try {
      await checkOwner();
    } catch (error) {
      record(String(error));
    } finally {
      checkingOwner = false;
      if (checkRequested) scheduleOwnerCheck();
    }
  }, 500);
}

async function checkOwner(): Promise<void> {
  const { server, workerName, enrolled } = settings;
  const serving = supervisor;
  if (!enrolled || !server || !serving || !acceptingConnections) return;
  const current = () =>
    acceptingConnections &&
    serving === supervisor &&
    settings.enrolled &&
    settings.server === server &&
    settings.workerName === workerName;
  const account = await personalWorkerStatus(sessionFetch, server, workerName);
  if (!account || !current()) return;
  if (
    account.owned &&
    (!settings.ownerId || settings.ownerId === account.userId)
  ) {
    if (!settings.ownerId) await serving.rememberOwner(account.userId);
    return;
  }
  const pair = JSON.stringify([server, workerName, account.userId]);
  if (prompted.has(pair)) return;
  prompted.add(pair);
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: text.mismatch,
    buttons: [text.enrollFor(account.userName), text.keep, text.pause],
    defaultId: 1,
    cancelId: 1,
  });
  if (!current()) return;
  if (response === 2) await serving.setServing(false);
  if (response === 0) {
    const latest = await personalWorkerStatus(sessionFetch, server, workerName);
    if (current() && latest?.userId === account.userId)
      await serving.switchAccount(account.userId);
  }
}

async function offerRelease(): Promise<void> {
  const newer = await newerRelease(sessionFetch, app.getVersion());
  if (newer === null) return;
  release = newer;
  showMenu();
}

function keepAwake(training: boolean): void {
  if (training && awake === null)
    awake = powerSaveBlocker.start("prevent-app-suspension");
  if (!training && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}

function shown(phase: Phase): void {
  keepAwake(phase.kind === "training");
  showMenu();
  if (phase.kind === "failed") record(phase.detail);
}

function serve(): void {
  const { server, ...serving } = settings;
  if (server === null) {
    showMenu();
    return;
  }
  const runtime = new Runtime(path.join(data, "runtime"), uv);
  const home = path.join(data, "worker");
  const worker = new HostedWorker(() => runtime.seedctl, home);
  supervisor = new Supervisor(
    {
      describe: async (signal) => {
        const shipped = await describePackage(sessionFetch, server, signal);
        return shipped && resolveRuntimePackage(shipped, signal);
      },
      prepareRuntime: (shipped, onInstall, signal) =>
        runtime.prepare(
          shipped,
          () => {
            onInstall();
            return downloadPackage(
              sessionFetch,
              server,
              shipped.manifest,
              signal,
            );
          },
          signal,
        ),
      bindDevice: (name, device, signal) =>
        bindTrainingDevice(runtime.seedctl, home, name, device, signal),
      enroll: (name, signal, expectedOwnerId) =>
        enroll(sessionFetch, server, name, signal, expectedOwnerId),
      configure: (name, token, device, signal) =>
        worker.configure(name, server, token, device?.id ?? "mps", signal),
      start: (name, onStatus, onExit) => worker.start(name, onStatus, onExit),
      stop: () => worker.stop(),
      drain: () => worker.drain(),
      newWorkerName,
      save,
      later: (ms, task) => {
        const timer = setTimeout(task, ms);
        return () => clearTimeout(timer);
      },
    },
    serving,
    shown,
  );
  shown(supervisor.phase);
  void supervisor.reconcile();
}

function connect(server: string, stillCurrent: () => boolean): Promise<void> {
  return connections.run(async () => {
    if (!acceptingConnections || !stillCurrent() || server === settings.server)
      return;
    const leaving = supervisor;
    await leaving?.close();
    supervisor = null;
    keepAwake(false);
    if (!acceptingConnections) {
      showMenu();
      return;
    }
    if (!stillCurrent()) {
      serve();
      return;
    }
    showMenu();
    lastUrl = null;
    await save({ server, enrolled: false, ownerId: null });
    if (!acceptingConnections) {
      showMenu();
      return;
    }
    serve();
  });
}

async function tryAddress(typed: string): Promise<void> {
  const attempt = ++addressAttempt;
  const current = () => attempt === addressAttempt;
  const server = parseServer(typed);
  if (server !== null && (await answers(sessionFetch, server))) {
    if (!acceptingConnections || !current()) return;
    await connect(server, current);
    if (acceptingConnections && current()) await showWorkbench();
  } else if (acceptingConnections && current()) await askForWorkbench(typed);
}

function changeWorkbench(): Promise<void> {
  addressAttempt++;
  return askForWorkbench();
}

function askForWorkbench(tried?: string, offline = false): Promise<void> {
  return frontWindow()
    .loadFile(connectPage, {
      query: {
        lang: text.lang,
        heading: offline ? text.offline : text.connectHeading,
        hint: offline ? (lastUrl ?? "") : text.connectHint,
        server: tried ?? settings.server ?? "",
        ...(settings.server && { cancel: text.cancel }),
        ...(offline && { retry: text.retry, change: text.changeWorkbench }),
        connect: text.connect,
        ...(tried && { refused: text.refused(tried) }),
      },
    })
    .catch(() => {}); // Unload can be cancelled by the current page.
}

async function showWorkbench(): Promise<void> {
  if (settings.server === null) await askForWorkbench();
  // Load failures are handled by the did-fail-load listener.
  else
    await frontWindow()
      .loadURL(lastUrl ?? settings.server)
      .catch(() => {});
}

function frontWindow(): BrowserWindow {
  if (window !== null) {
    window.show();
    window.focus();
    return window;
  }
  const opened = new BrowserWindow({
    width: 1280,
    height: 860,
    title: app.name,
    webPreferences: { sandbox: true },
  });
  const { webContents } = opened;
  webContents.setWindowOpenHandler(({ url }) => {
    if (opensInBrowser(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  const stay = (event: {
    url: string;
    isMainFrame: boolean;
    preventDefault(): void;
  }) => {
    if (!event.isMainFrame) return;
    const to = destination(event.url, settings.server, connectPage);
    if (to.kind === "workbench") return;
    event.preventDefault();
    if (to.kind === "cancel" || to.kind === "retry") {
      addressAttempt++;
      void showWorkbench();
    }
    if (to.kind === "change") void changeWorkbench();
    if (to.kind === "address") void tryAddress(to.typed);
    if (to.kind === "browser") void shell.openExternal(to.url);
  };
  webContents.on("will-navigate", stay);
  webContents.on("will-redirect", stay);
  // Calling preventDefault() overrides the page's beforeunload block and allows navigation.
  webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(opened, {
      type: "question",
      message: text.leaveHeading,
      detail: text.leaveDetail,
      buttons: [text.leave, text.stay],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) event.preventDefault();
  });
  webContents.on("did-fail-load", (_event, code, _reason, url, mainFrame) => {
    if (
      mainFrame &&
      code !== ERR_ABORTED &&
      settings.server &&
      URL.parse(url)?.origin === settings.server
    ) {
      lastUrl = url;
      void askForWorkbench(undefined, true);
    }
  });
  const navigated = (url: string) => {
    if (!settings.server || URL.parse(url)?.origin !== settings.server) return;
    lastUrl = url;
    supervisor?.navigated();
    scheduleOwnerCheck();
  };
  webContents.on("did-navigate", (_event, url) => navigated(url));
  webContents.on("did-navigate-in-page", (_event, url, mainFrame) => {
    if (mainFrame) navigated(url);
  });
  opened.on("closed", () => {
    window = null;
  });
  window = opened;
  return opened;
}

function showWindow(): void {
  if (window === null) void showWorkbench();
  else frontWindow();
}

session.defaultSession.setPermissionRequestHandler(
  (_contents, permission, grant) => grant(PERMITTED.has(permission)),
);
session.defaultSession.setPermissionCheckHandler((_contents, permission) =>
  PERMITTED.has(permission),
);
Menu.setApplicationMenu(
  Menu.buildFromTemplate([
    { role: "appMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ]),
);
// Keep running in the tray when all windows close.
app.on("window-all-closed", () => {});
app.on("activate", showWindow);
app.on("second-instance", showWindow);
finishBeforeQuit(
  app,
  () => {
    acceptingConnections = false;
    return connections.run(async () => {
      await supervisor?.close();
      await writes.run(async () => {});
    });
  },
  (error) => {
    acceptingConnections = true;
    const detail = error instanceof Error ? error.message : String(error);
    record(detail);
    dialog.showErrorBox(app.getName(), detail);
  },
);
setInterval(() => void supervisor?.update(), UPDATE_CHECK_MS);
setInterval(() => void offerRelease(), RELEASE_CHECK_MS);

serve();
void offerRelease();
await showWorkbench();
