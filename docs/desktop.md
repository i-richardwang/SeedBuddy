# Desktop app

Electron app (`desktop/`) for Apple Silicon macOS and Windows x64. Opens a SeedBuddy workbench window and hosts a local [personal Worker](seedctl.md#workers) for the signed-in account.

## Install

Download from [SeedBuddy Releases](https://github.com/i-richardwang/SeedBuddy/releases):
- **Windows x64**: Run `*-win-x64-setup.exe` (unsigned; accept SmartScreen). Probes CUDA driver/GPU capability, installs a matching PyTorch CUDA wheel (or falls back to CPU), and runs a CUDA forward/backward smoke test before binding the device.
- **macOS (Apple Silicon)**: Drag from `.dmg` to Applications; allow unsigned launch in **System Settings → Privacy & Security → Open Anyway**. Uses Metal (`mps`).

Checks GitHub releases (`desktop-v*`) on launch and daily.

## Runtime invariants

- **Origin & trust**: Window is locked to the configured workbench origin (external links open in the system browser; file drops blocked; clipboard-write only). Connecting trusts that workbench's shipped `seedctl` wheel—use HTTPS outside localhost/trusted LANs.
- **Personal Worker binding**: Auto-enrolls via `POST /api/personal-workers` on sign-in and stays bound to the enrolling account. When another account signs in, Desktop prompts with `Enroll for <userName>`, `Keep current Worker`, or `Pause Worker`; switching sends `X-Expected-Owner` so enrollment fails with HTTP `412` if the browser session changed again. Closing the window keeps serving in the tray; active training prevents idle sleep.
- **Runtime updates**: Fetches `/worker-package.json`, verifies host protocol and wheel SHA-256, installs via bundled `uv`, and polls every 15 min (draining active work before switching).
- **Process ownership & quit**: Uses host protocol 2 with stdin control and a stdout JSONL stream for live status. Cancellation terminates child trees via POSIX process groups or Windows Job Objects. `quit.ts` defers exit until cleanup and settings writes settle; if stop exceeds 40 s, ownership is retained rather than force-killing the profile lock holder. Runtime verification parses stdout JSON only.
- **App data**: `settings.json`, `runtime/`, `worker/profiles/<workerName>/` (directory `0700` and `config.toml` `0600` on non-Windows POSIX systems, plus rotating `worker.log`), and `failure.log`. The tray offers **Open logs** for `failure.log` and, once connected to a workbench, **Open Worker log** for `worker.log`.

## Development

```bash
cd desktop && bun install --frozen-lockfile && bun run dev
```

- Against a local dev workbench, build the worker wheel first ([Development](development.md#setup)).
- Windows builds require LLVM Clang + Visual Studio C++ Build Tools + Windows SDK.
- Package: `bun run package` (`release/SeedBuddy-<version>-mac-arm64.dmg` or `-win-x64-setup.exe`); cross-build Windows on Apple Silicon with Zig via `bun run package:win`.
- Verify: `make check-desktop`.

## Release

Push tag `desktop-v<version>` matching `desktop/package.json`:

```bash
tag="desktop-v$(cd desktop && bun -p 'require("./package.json").version')"
git tag "$tag" && git push origin "$tag"
```

CI builds native installers on macOS and Windows and publishes them with `desktop/release-notes.md`.
