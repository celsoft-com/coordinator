"""Role files: `roles/<row>.md` for each Agent Table row, and for a Review Agent `roles/review-<angle>.md` too, found by name.

The start hooks inject them at start, resume, and compaction alike; that is the one way an agent gets its role. Claude Code
shows only a preview of any one hook string over 10,000 characters, so the text is cut at paragraph breaks into parts of at
most LIMIT characters, and PARTS hook handlers each print one: `roles part <i> <role>` from a spawned agent's settings
(recall.settings_file), or `roles part <i>` from this repo's .claude/settings.json, which reads the role the role hook wrote.
"""
import json
import sys
import time
from pathlib import Path

from coordinator import launch
from coordinator.effort import ROOT

ROLES = ROOT / "roles"
HOOKS = ROOT / "tmp" / "hooks"
LIMIT = 9_000
PARTS = 6
# Hooks for one event run at once, so a part handler waits for the role hook to write this Session's role.
WAIT_SECONDS = 10
# Claude Code runs an event's hooks at once and adds each one's output as it finishes, so part i waits (i - 1) * STAGGER
# after its text is ready, which keeps the parts in order (checked with a real Session, rollouts/roles-b.md).
STAGGER = 0.5
# Roles the role hook writes whose role files come from their own settings instead (recall.settings_file).
OWN_SETTINGS = ("architect",)


def files(role: str | None) -> list[Path]:
    """The role files for a Roster role: an Agent Table row, `dev`, or a Review Agent's angle such as `security`."""
    row = launch.role_of({"role": role})
    found = [ROLES / f"{row}.md"]
    if row == "review" and role not in (None, "review"):
        found.append(ROLES / f"review-{role}.md")
    return [path for path in found if path.is_file()]


def parts(role: str | None) -> list[str]:
    paths = files(role)
    paragraphs = [p for path in paths for p in [f"# Role file {path}", *path.read_text().strip().split("\n\n")]]
    # A part breaks between paragraphs, else between the lines of one too long (a numbered list), else inside a line.
    pieces = [(line[i:i + LIMIT], "\n" if n else "\n\n")
              for paragraph in paragraphs
              for n, line in enumerate(paragraph.split("\n") if len(paragraph) > LIMIT else [paragraph])
              for i in range(0, len(line), LIMIT)]
    chunks, current = [], ""
    for piece, sep in pieces:
        if current and len(current) + len(sep) + len(piece) > LIMIT:
            chunks.append(current)
            current = ""
        current = f"{current}{sep}{piece}" if current else piece
    if current:
        chunks.append(current)
    names = ", ".join(str(path) for path in paths)
    return [f"Your role, part {i} of {len(chunks)}, from {names}; given at every start, resume, and compaction. "
            f"Reread it there when told your role changed.\n\n{chunk}" for i, chunk in enumerate(chunks, 1)]


def session_role(event: dict) -> str | None:
    path = HOOKS / f"{event.get('session_id', 'none')}.role"
    deadline = time.monotonic() + WAIT_SECONDS
    while not path.exists():
        if time.monotonic() > deadline:
            return None
        time.sleep(0.1)
    role = path.read_text().strip()
    return None if role in OWN_SETTINGS else role


def main(argv: list[str]) -> None:
    _, index, *rest = argv
    role = rest[0] if rest else session_role(json.load(sys.stdin))
    found = parts(role) if role else []
    if int(index) <= len(found):
        time.sleep((int(index) - 1) * STAGGER)
        print(found[int(index) - 1])


if __name__ == "__main__":
    main(sys.argv[1:])
