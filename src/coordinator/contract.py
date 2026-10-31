"""The Tool Contract: the tools the Overwatcher needs before it may work, listed in tools.toml.

Stdlib only, and imported by the Guard straight from src/, so it must not import the rest of the package.
"""

import json
import subprocess
import time
import tomllib
from pathlib import Path

FILE = "tools.toml"
CHECK_SECONDS = 20


def requirements(root: Path) -> list[dict]:
    return tomllib.loads((root / FILE).read_text()).get("tool", [])


def missing(root: Path) -> list[dict]:
    return [t for t in requirements(root) if not met(t, root)]


def met(tool: dict, root: Path) -> bool:
    try:
        return subprocess.run(["/bin/sh", "-c", tool["check"]], cwd=root, capture_output=True, timeout=CHECK_SECONDS).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def describe(gaps: list[dict]) -> str:
    lines = ["The Tool Contract is not met, so the Overwatcher must not work. Nothing is installed for you; once these are in place it resumes on its own:"]
    lines += [f"- tool `{t['name']}`: missing or not working; check with `{t['check']}`." for t in gaps]
    lines.append(f"Every tool call is refused until a recheck finds them all, and each attempt rechecks. Sean can recheck by hand with `mise run coord -- contract` ({FILE} lists everything).")
    return "\n".join(lines)


def check(root: Path, state: Path) -> str | None:
    """Recheck every tool, record the result in `state`, and return why the Overwatcher must stop, or None."""
    gaps = missing(root)
    state.parent.mkdir(parents=True, exist_ok=True)
    state.write_text(json.dumps({"at": time.time(), "missing": [t["name"] for t in gaps]}))
    return describe(gaps) if gaps else None


def gate(root: Path, state: Path) -> str | None:
    """For each tool call: free once a check found everything, else recheck now."""
    try:
        if json.loads(state.read_text()).get("missing") == []:
            return None
    except (OSError, ValueError):
        pass
    return check(root, state)
