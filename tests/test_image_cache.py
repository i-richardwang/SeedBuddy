from __future__ import annotations

import hashlib
import os
from pathlib import Path

import pytest

from seedctl.worker import images
from seedctl.worker.images import ImageCache


@pytest.fixture(params=["fine", "coarse"])
def clock(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    if request.param == "fine":
        return
    # Simulate coarse filesystem mtime granularity where timestamps tie.
    replace, touch = os.replace, os.utime

    def written(source: Path, target: Path) -> None:
        replace(source, target)
        touch(target, (0, 0))

    monkeypatch.setattr(images.os, "replace", written)
    monkeypatch.setattr(images.os, "utime", lambda path: touch(path, (0, 0)))


@pytest.mark.usefixtures("clock")
def test_the_cache_forgets_the_least_recently_used_image_nothing_pins(
    tmp_path: Path,
) -> None:
    contents = {
        hashlib.sha256(bytes([n]) * 10).hexdigest(): bytes([n]) * 10 for n in range(3)
    }
    touched, stale, pinned = contents
    cache = ImageCache(tmp_path, budget_bytes=20)

    def read(digest: str) -> None:
        cache.fetch(digest, contents.__getitem__).result()
        cache.release(digest)

    try:
        read(touched)
        read(stale)
        read(touched)
        with cache.holding([pinned], contents.__getitem__) as pending:
            pending[pinned].result()
            read(touched)
            assert not cache.path(stale).exists()
            assert cache.path(touched).is_file()
            cache.budget_bytes = 0
            read(touched)
            assert not cache.path(touched).exists()
            assert cache.path(pinned).is_file()
    finally:
        cache.close()


def test_trim_tolerates_files_removed_concurrently(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    contents = {
        hashlib.sha256(bytes([n]) * 10).hexdigest(): bytes([n]) * 10 for n in range(3)
    }
    vanished_before_stat, vanished_before_unlink, kept = contents
    cache = ImageCache(tmp_path, budget_bytes=10)
    try:
        for digest in contents:
            cache.fetch(digest, contents.__getitem__).result()
        cache.path(vanished_before_stat).unlink()
        original_unlink = Path.unlink

        def flaky_unlink(self: Path, missing_ok: bool = False) -> None:
            if self == cache.path(vanished_before_unlink):
                original_unlink(self)
                raise FileNotFoundError(self)
            original_unlink(self, missing_ok=missing_ok)

        monkeypatch.setattr(Path, "unlink", flaky_unlink)
        for digest in contents:
            cache.release(digest)
        assert not cache.path(vanished_before_stat).exists()
        assert not cache.path(vanished_before_unlink).exists()
        assert cache.path(kept).is_file()
    finally:
        cache.close()
