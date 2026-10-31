import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REMIND_EVERY = 10
REMINDERS = {
    "overwatch": "Overwatch: run coordinators and evolve this system through the maintainer agent only; land (it tells coordinators what changed); replies in a few short lines.",
    "coordinator": "Coordinator: drive agents only through `mise run coord`; brief before acting, escalate what policy reserves for Sean, record every answer with resolve.",
}


def role(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.role"
    return path.read_text().strip() if path.exists() else "dev"


def effort_slug(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.effort"
    return os.environ.get("COORD_EFFORT") or (path.read_text().strip() if path.exists() else "")


def deny(reason: str) -> None:
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))
    sys.exit(0)


def guard(event: dict, who: str) -> None:
    tool, args = event.get("tool_name", ""), event.get("tool_input", {})
    if tool == "Bash":
        cmd = args.get("command", "").strip()
        if who == "overwatch":
            if not re.match(r"mise run coord -- ", cmd) or re.search(r"[;&|`\n<>]|\$\(", cmd):
                deny("Overwatch only runs `mise run coord -- ...`; changes to this system go through the maintainer agent.")
        elif re.search(r"(^|[;&|(]\s*)herdr\s", cmd):
            deny("Coordinators drive agents through `mise run coord -- ...`, not raw herdr. Use brief/tell/approve/choose; read/keys are the last resort.")
    elif tool in ("Edit", "Write", "NotebookEdit"):
        if who == "overwatch":
            deny("Overwatch does not edit files.")
        path = Path(args.get("file_path") or args.get("notebook_path", "")).resolve()
        allowed = [ROOT / "tmp" / "efforts" / effort_slug(event), ROOT / "archetypes", ROOT / "roles"]
        if not any(path.is_relative_to(a) for a in allowed):
            deny("Coordinators only edit their effort files, archetypes/, and roles/. Repo work belongs to the agents.")


def remind(event: dict, who: str) -> None:
    state = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.count"
    state.parent.mkdir(parents=True, exist_ok=True)
    count = int(state.read_text()) + 1 if state.exists() else 1
    state.write_text(str(count))
    if count % REMIND_EVERY == 0:
        print(REMINDERS[who])


if __name__ == "__main__":
    event = json.load(sys.stdin)
    who = role(event)
    if who != "dev":
        {"pretool": guard, "remind": remind}[sys.argv[1]](event, who)
