"""The Harness Agent: the worker the Overwatcher starts to change skills and config (harness/, install.toml) or to audit them.

Its work shows on the one Harness page (Effort.harness()). Audit reports are kept there, so the audit-and-reset piece
can read the latest with `latest_audit()`.
"""

import re
import shutil
from datetime import datetime
from pathlib import Path

from coordinator.effort import ROOT, Effort

# All a Harness Agent may change, relative to the repo: the Guard holds its edits to these and Landing refuses a branch that strays.
PATHS = ("harness", "install.toml", "tests/test_install.py", "tests/test_skills.py", "tests/data",
         "CLAUDE.md", "GLOSSARY.md", "roles/harness.md", "roles/harness-audit.md", "tmp/harness-audit.md")
AUDIT_CHECKS = "roles/harness-audit.md"
# Where an audit writes its findings, inside the Harness Agent's own checkout.
AUDIT_OUTPUT = Path("tmp") / "harness-audit.md"


def slug_for(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:24].strip("-")
    if not slug:
        raise SystemExit("give the task a short slug of letters and digits")
    return slug


def audit_slug(now: datetime | None = None) -> str:
    return "audit-" + (now or datetime.now()).strftime("%Y%m%d-%H%M")


def kickoff(task: str) -> str:
    return (
        f"Your Task from the Overwatcher: {task}\n\n"
        "Keep the Harness page current with the bus MCP tools `mcp__bus__report_set`, `mcp__bus__hold`, and `mcp__bus__doing`. "
        "A question for Sean goes on the page with `mcp__bus__decide`, with its `background` (what led here and what he needs to know); his answer arrives here as WEB>HARNESS:. "
        "When the change is ready, rebase onto local main, run `mise run test`, and reply \"ready to land\" with every commit and the branch head (`git rev-parse HEAD`), adding no commit after it without a new report."
    )


def audit_task() -> str:
    return (f"A full audit of harness/ and install.toml: follow {AUDIT_CHECKS} exactly, write every finding to {AUDIT_OUTPUT} in your checkout, "
            "change nothing else, and reply with the count per category and \"audit done\".")


def outside(changed: list[str]) -> list[str]:
    return [f for f in changed if not any(f == p or f.startswith(p + "/") for p in PATHS)]


def save_audit(worktree: str | Path) -> Path | None:
    """Keep an audit's findings on the Harness page once its agent closes; None when it wrote none."""
    found = Path(worktree) / AUDIT_OUTPUT
    if not found.is_file():
        return None
    folder = Effort.harness().dir / "audits"
    folder.mkdir(parents=True, exist_ok=True)
    kept = folder / f"{datetime.now().strftime('%Y%m%d-%H%M%S')}.md"
    shutil.copyfile(found, kept)
    Effort.harness().log("audit-saved", path=str(kept))
    return kept


def latest_audit() -> Path | None:
    folder = Effort.harness().dir / "audits"
    return max(folder.glob("*.md"), default=None) if folder.is_dir() else None
