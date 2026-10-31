"""The Tool Contract: what the Overwatcher needs before it may work, listed in tools.toml.

Stdlib only, and imported by the Guard straight from src/, so it must not import the rest of the package.
"""

import json
import re
import subprocess
import time
import tomllib
from pathlib import Path

FILE = "tools.toml"
CHECK_SECONDS = 20


def requirements(root: Path) -> list[dict]:
    data = tomllib.loads((root / FILE).read_text())
    return [{"kind": "tool", **t} for t in data.get("tool", [])] + [{"kind": "secret", **s} for s in data.get("secret", [])]


def missing(root: Path) -> list[dict]:
    return [r for r in requirements(root) if not met(r, root)]


def met(req: dict, root: Path) -> bool:
    if req["kind"] == "secret":
        return secret_set(root / req["file"], req["name"])
    try:
        return subprocess.run(["/bin/sh", "-c", req["check"]], cwd=root, capture_output=True, timeout=CHECK_SECONDS).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def secret_set(path: Path, name: str) -> bool:
    # A non-empty assignment test only: the value is never returned, logged, or printed.
    if not path.is_file():
        return False
    found = False
    for line in path.read_text().splitlines():
        if m := re.match(rf"\s*(?:export\s+)?{re.escape(name)}\s*=(.*)$", line):
            value = m.group(1).strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            found = bool(value.strip())
    return found


def describe(gaps: list[dict], root: Path) -> str:
    lines = ["The Tool Contract is not met, so the Overwatcher must not work. Nothing is installed for you; once these are in place it resumes on its own:"]
    for r in gaps:
        if r["kind"] == "tool":
            lines.append(f"- tool `{r['name']}`: missing or not working; check with `{r['check']}`.")
        else:
            lines.append(f"- secret `{r['name']}`: needs a non-empty `{r['name']}=` line in {root / r['file']}; fill it with the secrets skill, never by printing it.")
    lines.append(f"Every tool call is refused until a recheck finds them all, and each attempt rechecks. Sean can recheck by hand with `mise run coord -- contract` ({FILE} lists everything).")
    return "\n".join(lines)


def check(root: Path, state: Path) -> str | None:
    """Recheck everything, record the result in `state`, and return why the Overwatcher must stop, or None."""
    gaps = missing(root)
    state.parent.mkdir(parents=True, exist_ok=True)
    state.write_text(json.dumps({"at": time.time(), "missing": [r["name"] for r in gaps]}))
    return describe(gaps, root) if gaps else None


def gate(root: Path, state: Path) -> str | None:
    """For each tool call: free once a check found everything, else recheck now."""
    try:
        if json.loads(state.read_text()).get("missing") == []:
            return None
    except (OSError, ValueError):
        pass
    return check(root, state)
