from __future__ import annotations

import argparse
import getpass
import json
import sys
from contextlib import redirect_stdout
from dataclasses import replace
from typing import Any, Protocol

from seedctl.worker.host.launchd import (
    require_launchd,
    restart_service,
    start_service,
    stop_service,
)
from seedctl.worker.host.operations import (
    doctor_profile,
    preflight_profile,
    probe_device,
    profile_summary,
    remove_profile,
    run_profile,
    tail_log,
)
from seedctl.worker.host.profiles import (
    WorkerProfile,
    list_profiles,
    load_profile,
    profile_exists,
    save_profile,
)
from seedctl.worker.runtime import runtime_description
from seedctl.worker.session import DEFAULT_POLL_SECONDS


def _read_token() -> str:
    if sys.stdin.isatty():
        return getpass.getpass("Worker token from the workbench: ")
    return sys.stdin.readline().strip()


def _setup(args: argparse.Namespace) -> int:
    replacing = profile_exists(args.profile)
    if replacing and not args.force:
        raise FileExistsError(
            f"worker profile already exists: {args.profile}; use --force to replace it"
        )
    if not args.no_service:
        require_launchd()
    token = _read_token()
    profile = WorkerProfile(
        server_url=args.server,
        token=token,
        device=args.device,
        poll_seconds=args.poll_seconds,
    )
    for check in preflight_profile(args.profile, profile):
        print(check)
    path = save_profile(args.profile, profile)
    print(f"saved worker profile: {path}")
    if args.no_service:
        return 0
    if replacing:
        restart_service(args.profile)
    else:
        start_service(args.profile)
    print(f"started {args.profile}")
    return 0


def _list(_args: argparse.Namespace) -> int:
    for name in list_profiles():
        print(profile_summary(name))
    return 0


def _status(args: argparse.Namespace) -> int:
    print(profile_summary(args.profile))
    return 0


def _start(args: argparse.Namespace) -> int:
    require_launchd()
    profile = load_profile(args.profile)
    for check in preflight_profile(args.profile, profile):
        print(check)
    start_service(args.profile)
    return 0


def _stop(args: argparse.Namespace) -> int:
    require_launchd()
    load_profile(args.profile)
    stop_service(args.profile)
    return 0


def _remove(args: argparse.Namespace) -> int:
    remove_profile(args.profile)
    print(f"removed worker profile: {args.profile}")
    return 0


def _restart(args: argparse.Namespace) -> int:
    require_launchd()
    profile = load_profile(args.profile)
    for check in preflight_profile(args.profile, profile):
        print(check)
    restart_service(args.profile)
    return 0


def _logs(args: argparse.Namespace) -> int:
    load_profile(args.profile)
    tail_log(args.profile, lines=args.lines, follow=args.follow)
    return 0


def _run(args: argparse.Namespace) -> int:
    return run_profile(args.profile, hosted=args.hosted)


def _doctor(args: argparse.Namespace) -> int:
    for check in doctor_profile(args.profile):
        print(check)
    return 0


def _probe_device(_args: argparse.Namespace) -> int:
    with redirect_stdout(sys.stderr):
        result = probe_device()
    print(json.dumps(result))
    return 0


def _set_device(args: argparse.Namespace) -> int:
    profile = replace(load_profile(args.profile), device=args.device)
    profile.settings(args.profile)
    save_profile(args.profile, profile)
    return 0


def _runtime(_args: argparse.Namespace) -> int:
    # Keep stdout reserved for the JSON host response; dependencies may print on import.
    with redirect_stdout(sys.stderr):
        description = runtime_description()
    print(json.dumps(description))
    return 0


class SubparserCollection(Protocol):
    def add_parser(self, name: str, **kwargs: Any) -> argparse.ArgumentParser: ...


def add_worker_commands(commands: SubparserCollection) -> None:
    worker = commands.add_parser("worker", help="Manage native Worker services")
    worker_commands = worker.add_subparsers(dest="worker_command", required=True)
    runtime = worker_commands.add_parser(
        "runtime", help="Check the installed hosted runtime"
    )
    runtime.set_defaults(handler=_runtime)
    worker_commands.add_parser(
        "probe-device", help="Verify a CUDA or MPS training device"
    ).set_defaults(handler=_probe_device)
    bind = worker_commands.add_parser(
        "set-device", help="Set a profile training device"
    )
    bind.add_argument("profile")
    bind.add_argument("device")
    bind.set_defaults(handler=_set_device)
    setup = worker_commands.add_parser(
        "setup", help="Create a Worker profile and start its service"
    )
    setup.add_argument("profile")
    setup.add_argument("--server", required=True)
    setup.add_argument("--device")
    setup.add_argument("--poll-seconds", type=float, default=DEFAULT_POLL_SECONDS)
    setup.add_argument(
        "--force", action="store_true", help="Replace an existing profile"
    )
    setup.add_argument(
        "--no-service",
        action="store_true",
        help="Save the profile without a launchd service, for `worker run`",
    )
    setup.set_defaults(handler=_setup)

    listing = worker_commands.add_parser("list", help="List Worker profiles")
    listing.set_defaults(handler=_list)
    for action, help_text, handler in (
        ("remove", "Unload the service and delete its local profile", _remove),
        ("status", "Show local process and service state", _status),
        ("start", "Install and start a Worker service", _start),
        ("stop", "Stop and unload a Worker service", _stop),
        ("restart", "Restart a Worker service", _restart),
        ("doctor", "Validate a profile, runtime, and accelerator", _doctor),
    ):
        command = worker_commands.add_parser(action, help=help_text)
        command.add_argument("profile")
        command.set_defaults(handler=handler)
    run = worker_commands.add_parser("run", help="Run a profile in the foreground")
    run.add_argument("profile")
    run.add_argument(
        "--hosted",
        action="store_true",
        help="Stop when the program that started this one closes its standard input",
    )
    run.set_defaults(handler=_run)
    logs = worker_commands.add_parser("logs", help="Show Worker logs")
    logs.add_argument("profile")
    logs.add_argument("--lines", type=int, default=100)
    logs.add_argument("--follow", action="store_true")
    logs.set_defaults(handler=_logs)
