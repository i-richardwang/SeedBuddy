from __future__ import annotations

import logging
import os
import shutil
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from seedctl.io.files import content_digest, verify_digest
from seedctl.io.image_io import CANONICAL_EXTENSION

LOGGER = logging.getLogger(__name__)

BUDGET_BYTES = 20 * 1024**3
DOWNLOADS = 4
POLL_SECONDS = 0.5
_PARTIAL = ".partial"

Download = Callable[[str], bytes]


class ImageCache:
    def __init__(self, root: Path, budget_bytes: int = BUDGET_BYTES) -> None:
        self.root = root
        self.budget_bytes = budget_bytes
        self._lock = threading.Lock()
        # Ordered by recency (LRU first).
        self._sizes: dict[str, int] = {}
        self._pins: Counter[str] = Counter()
        self._pending: dict[str, Future[Path]] = {}
        self._pool = ThreadPoolExecutor(
            max_workers=DOWNLOADS, thread_name_prefix="image-fetch"
        )
        shutil.rmtree(root / _PARTIAL, ignore_errors=True)
        held = [(path, path.stat()) for path in root.glob(f"??/*{CANONICAL_EXTENSION}")]
        for path, status in sorted(held, key=lambda image: image[1].st_mtime):
            self._sizes[path.name.removesuffix(CANONICAL_EXTENSION)] = status.st_size

    def path(self, digest: str) -> Path:
        return self.root / digest[:2] / f"{digest}{CANONICAL_EXTENSION}"

    def fetch(self, digest: str, download: Download) -> Future[Path]:
        """Pin digest and return a deduplicated path future; caller must always call release()."""
        with self._lock:
            self._pins[digest] += 1
            if digest in self._sizes and self._touch(digest):
                done: Future[Path] = Future()
                done.set_result(self.path(digest))
                return done
            pending = self._pending.get(digest)
            if pending is None:
                pending = self._pool.submit(self._download, digest, download)
                self._pending[digest] = pending
            return pending

    def release(self, digest: str) -> None:
        with self._lock:
            self._pins[digest] -= 1
            if self._pins[digest] <= 0:
                del self._pins[digest]
            self._trim()

    @contextmanager
    def holding(
        self, digests: Iterable[str], download: Download
    ) -> Iterator[dict[str, Future[Path]]]:
        pending: dict[str, Future[Path]] = {}
        try:
            for digest in dict.fromkeys(digests):
                pending[digest] = self.fetch(digest, download)
            yield pending
        finally:
            for digest in pending:
                self.release(digest)

    def close(self) -> None:
        self._pool.shutdown(wait=True, cancel_futures=True)

    def _download(self, digest: str, download: Download) -> Path:
        try:
            started = time.monotonic()
            data = download(digest)
            verify_digest(content_digest(data), digest)
            target = self.path(digest)
            target.parent.mkdir(parents=True, exist_ok=True)
            partial = self.root / _PARTIAL / f"{digest}.{uuid4().hex}"
            partial.parent.mkdir(parents=True, exist_ok=True)
            partial.write_bytes(data)
            os.replace(partial, target)
            with self._lock:
                self._sizes[digest] = len(data)
            LOGGER.info(
                "fetched %s (%.1f MB) in %.1fs",
                digest,
                len(data) / 1e6,
                time.monotonic() - started,
            )
            return target
        finally:
            with self._lock:
                self._pending.pop(digest, None)

    def _trim(self) -> None:
        total = sum(self._sizes.values())
        if total <= self.budget_bytes:
            return
        # Sort by mtime to reflect cross-process access; Timsort preserves in-process LRU
        # order when filesystem mtime granularity ties.
        timed: list[tuple[float, str]] = []
        for digest in list(self._sizes):
            if digest in self._pins:
                continue
            try:
                timed.append((self.path(digest).stat().st_mtime, digest))
            except FileNotFoundError:
                total -= self._sizes.pop(digest)
        timed.sort(key=lambda entry: entry[0])
        for _mtime, digest in timed:
            if total <= self.budget_bytes:
                break
            try:
                self.path(digest).unlink()
            except FileNotFoundError:
                pass
            total -= self._sizes.pop(digest)

    def _touch(self, digest: str) -> bool:
        """Update mtime and LRU order; return False to trigger a re-fetch if the file disappeared on disk."""
        try:
            os.utime(self.path(digest))
        except FileNotFoundError:
            del self._sizes[digest]
            return False
        self._sizes[digest] = self._sizes.pop(digest)
        return True


def wait_for(
    future: Future[Path],
    cancelled: Callable[[], bool],
) -> Path:
    while True:
        if cancelled():
            raise CancelledError
        try:
            return future.result(timeout=POLL_SECONDS)
        except FutureTimeoutError:
            continue
