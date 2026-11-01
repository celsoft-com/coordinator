"""The Architect: the agent Sean talks to directly about how the system should work, owner of the Design Document.

It runs in the main checkout, on the Architect page's Roster (Effort.architect()), and may edit only the Design Document,
which it commits with `save`, so its edits never leave the live checkout dirty for a Landing.
"""
import subprocess
from pathlib import Path

from coordinator import bus
from coordinator.effort import ROOT, Effort

BRIEF = "roles/architect.md"
# Relative to the checkout: the one file the Architect may edit (the Guard's ARCHITECT_PATH says the same).
DESIGN = "DESIGN.md"


class SaveError(RuntimeError):
    pass


def recall(root: Path = ROOT) -> str:
    """The Design Document as the Architect rereads it at every start, resume, and compaction."""
    path = root / DESIGN
    if not path.is_file():
        return f"There is no Design Document yet ({DESIGN} at the repo root); writing its first version is your work."
    return f"# The Design Document ({DESIGN}), reread at start; it is your only memory of the design\n\n{path.read_text().strip()}"


def git(root: Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise SaveError(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def save(message: str, root: Path = ROOT) -> dict:
    """Commit the Design Document alone on the main checkout's branch; anything else staged or changed is left as it is."""
    if git(root, "rev-parse", "--git-dir") != git(root, "rev-parse", "--git-common-dir"):
        raise SaveError("the Design Document is saved only from the main checkout")
    if not git(root, "status", "--porcelain", "--", DESIGN):
        raise SaveError(f"{DESIGN} has no changes to save")
    git(root, "add", "--", DESIGN)
    git(root, "commit", "-q", "-m", f"docs(design): {message}", "--only", "--", DESIGN)
    sha = git(root, "rev-parse", "--short", "HEAD")
    Effort.architect().log("design-saved", commit=sha, message=message)
    # A save brings DESIGN.md up to date with everything landed so far, so it clears every open diagram debt.
    cleared = bus.call("diagram.clear", note=f"architect save {sha}: {message}")["cleared"]
    return {"saved": DESIGN, "commit": sha, "debt_cleared": cleared}

