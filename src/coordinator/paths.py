"""Where things live for Sean's install command: this checkout and the main checkout."""

import subprocess
from datetime import UTC, datetime
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@cache
def main_root() -> Path:
    """The main checkout of this repo, even when this code runs from a linked worktree."""
    try:
        out = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                             capture_output=True, text=True, timeout=10, check=True).stdout.strip()
        return Path(out).parent
    except (OSError, subprocess.SubprocessError):
        return ROOT


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")
