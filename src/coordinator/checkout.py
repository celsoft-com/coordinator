"""The one way a Landing, a ready_check, or a committer change starts a process in a checkout: its own code or tools (git, mise,
the tests, the install, the committer's own process), with an environment built from a clean base, never the caller's.

The caller's environment once carried the committer's PYTHONPATH and COORD_RUN_STEPS into a worker's test run, so land's tests
imported the main checkout's code and every fake land in the suite wrote into the live run's step file (FAILURES.md,
2026-11-01). Stripping a hand-kept list let each new variable through; here only BASE crosses, PATH loses any entry inside a
checkout or a virtualenv (mise puts the checkout's own back), and anything else is named by the caller in `extra`.
"""
import os
import subprocess
from pathlib import Path

from coordinator.effort import ROOT

# What a process needs from the user's session to find its tools, config, and keys; nothing of this system's own.
BASE = ("HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "LANG", "SSH_AUTH_SOCK")
PREFIXES = ("LC_", "XDG_")


def run(path: str | Path, argv: list[str], *, input: str | None = None, extra: dict | None = None,
        new_session: bool = False) -> subprocess.CompletedProcess:
    """Run argv in path, its output captured as text, with only BASE, a cleaned PATH, and extra in its environment. A path that
    is no directory (a worktree removed since) fails like a command that failed, exit 128, as `git -C` did, so every caller's
    own refusal applies."""
    if not Path(path).is_dir():
        return subprocess.CompletedProcess(argv, 128, "", f"no checkout at {path}")
    return subprocess.run(argv, cwd=path, input=input, capture_output=True, text=True, env=environment(path, extra),
                          start_new_session=new_session)


def environment(path: str | Path, extra: dict | None = None) -> dict:
    env = {k: v for k, v in os.environ.items() if k in BASE or k.startswith(PREFIXES)}
    env["PATH"] = os.pathsep.join(p for p in os.environ.get("PATH", "").split(os.pathsep) if p and not _owned(Path(p), Path(path)))
    return {**env, **(extra or {})}


def _owned(entry: Path, path: Path) -> bool:
    # A checkout's own bin (its .venv, mise's shims for it) or any virtualenv's, which would run another checkout's code.
    entry = entry.resolve()
    return entry.is_relative_to(ROOT) or entry.is_relative_to(path.resolve()) or (entry.parent / "pyvenv.cfg").exists()
