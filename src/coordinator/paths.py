"""Where things live: this checkout, the main checkout, and the live state folder."""

import subprocess
from datetime import UTC, datetime
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "src"
AGENTS = ROOT / "agents"


@cache
def main_root() -> Path:
    """The main checkout of this repo, even when this code runs from a linked worktree."""
    try:
        out = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                             capture_output=True, text=True, timeout=10, check=True).stdout.strip()
        return Path(out).parent
    except (OSError, subprocess.SubprocessError):
        return ROOT


def is_main_checkout() -> bool:
    return ROOT == main_root()


def live_state() -> Path:
    return main_root() / "tmp" / "v1"


def sandbox_state() -> Path:
    """This checkout's own Sandbox, so each worktree has one of its own."""
    return ROOT / "tmp" / "sandbox"


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")
