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
    "planner": "Planner: research and write only your Plan's plan.json; questions for the Overwatcher go through `plan ask`; hand off only once Sean approves.",
}
# A Planner researches across Sean's repos but changes nothing, so its shell is limited to commands that only read.
READ_ONLY = re.compile(r"^(ls|cat|head|tail|wc|grep|rg|find|tree|file|stat|git\s+(-C\s+\S+\s+)?(log|show|diff|status|blame|branch|ls-files|rev-parse|grep))\b")
WRITES = re.compile(r"[;&|`\n<>]|\$\(|\s-(exec|execdir|delete|ok|fprint\w*)\b|\s--output\b")


def role(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.role"
    return path.read_text().strip() if path.exists() else "dev"


def effort_slug(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.effort"
    return os.environ.get("COORD_EFFORT") or (path.read_text().strip() if path.exists() else "")


def plan_slug(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.plan"
    return os.environ.get("COORD_PLAN") or (path.read_text().strip() if path.exists() else "")


def guard_planner(event: dict) -> None:
    tool, args = event.get("tool_name", ""), event.get("tool_input", {})
    if tool == "Bash":
        cmd = args.get("command", "").strip()
        if WRITES.search(cmd) or not (re.match(r"mise run coord -- plan ", cmd) or READ_ONLY.match(cmd)):
            deny("A Planner only reads: `mise run coord -- plan ...` or a single read-only command (ls, cat, grep, rg, find, git log/show/diff/status), with no pipes or redirection. Use Read, Grep, and Glob for the rest.")
    elif tool in ("Edit", "Write", "NotebookEdit"):
        path = Path(args.get("file_path") or args.get("notebook_path", "")).resolve()
        folder = ROOT / "tmp" / "plans" / plan_slug(event)
        if not plan_slug(event) or path.parent != folder or not (path.name == "plan.json" or path.suffix == ".md"):
            deny(f"A Planner writes only its Plan: {folder}/plan.json, plus notes as .md files beside it.")


def deny(reason: str) -> None:
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))
    sys.exit(0)


def guard(event: dict, who: str) -> None:
    if who == "planner":
        return guard_planner(event)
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
