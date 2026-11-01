import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REMIND_EVERY = 10
REMINDERS = {
    "overwatch": "Overwatch: run coordinators and evolve this system through the maintainer agent only; land (it tells coordinators what changed); replies in a few short lines.",
    "coordinator": "Coordinator: drive agents only through the bus MCP tools (mcp__bus__*); brief before acting, escalate what policy reserves for Sean, record every answer with resolve.",
    "planner": "Planner: research and write only your Plan's plan.json; questions for the Overwatcher go through mcp__bus__plan_ask; hand off with mcp__bus__plan_handoff only once Sean approves.",
    "harness": "Harness Agent: edit only harness/, install.toml, and their tests and docs; everything lives in this repo and installs by the manifest; never push or install for real.",
    "architect": "Architect: edit only DESIGN.md and save it with mcp__bus__architect_save; never write code; defend the design and push back.",
}
# The Harness Agent changes skills and config only: these, relative to its checkout, are all it may edit (harness.PATHS, which Landing checks too).
HARNESS_PATHS = ("harness", "install.toml", "tests/test_install.py", "tests/test_skills.py", "tests/data",
                 "CLAUDE.md", "GLOSSARY.md", "roles/harness.md", "roles/harness-audit.md", "tmp/harness-audit.md")
# What would install for real, publish, or reach outside this repo for config.
HARNESS_BASH = re.compile(r"\bgit\s+push\b|\blaunchctl\b|\bcoord\s+--\s+install\b(?!.*--check)|\bnpx\s+(-y\s+)?skills\b|\bchezmoi\b")
# A Planner researches across Sean's repos but changes nothing, so its shell is limited to commands that only read.
READ_ONLY = re.compile(r"^(ls|cat|head|tail|wc|grep|rg|find|tree|file|stat|git\s+(-C\s+\S+\s+)?(log|show|diff|status|blame|branch|ls-files|rev-parse|grep))\b")
# Every agent action is a bus MCP tool (actions.py); of the CLI a Coordinator keeps only its Watcher, which streams under Monitor.
# A page flag (--architect, --harness, --maintenance <slug>, --effort <token>) is the tool's effort, not part of its name, and
# only report, plan, issue, and architect take a subcommand into it.
CLI = re.compile(r"\bcoord\s+--\s+(?:--(?:architect|harness|maintenance\s+\S+|effort\s+\S+)\s+)*(?!watch\b)"
                 r"(?P<command>(?:report|plan|issue|architect)\s+[a-z]+|[a-z][a-z-]*)")
# A Planner may author mockups beside its Plan, but never touch the files the system keeps there.
PLAN_FILES = {".md", ".json", ".html", ".css", ".js", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp"}
SYSTEM_FILES = {"session.json", "log.jsonl"}
ARTIFACT_ACTIONS = {"publish", "read", "quickstart", "open", "list"}
DESIGN_SKILLS = {"artifact-design", "artifact-diagramming", "artifact-capabilities", "dataviz", "anatomy", "artifacts",
                 "codebase-design", "domain-modeling"}
# The Architect owns the Design Document and writes nothing else (architect.DESIGN).
ARCHITECT_PATH = "DESIGN.md"
ARCHITECT_SKILLS = DESIGN_SKILLS | {"improve-codebase-architecture", "grilling", "code-quality", "writing-style"}
# A coord command as the Guard lets a Session without bus tools keep running it (keeps_cli).
COORD = re.compile(r"^(mise\s+(-C\s+\S+\s+)?run\s+(-q\s+)?coord\s+--\s)")
MISSING = ("If that tool is not in your list, the bus's change notice did not reach your Session: tell your lead with mcp__bus__send "
           "so it is logged as a Failure and repaired; never work around it.")
WRITES = re.compile(r"\s-(exec|execdir|delete|ok|fprint\w*)\b|\s--output\b")


def shell_syntax(cmd: str) -> bool:
    """Whether the command chains, pipes, redirects, or substitutes: an operator outside quotes, or `...` or $( outside
    single quotes, where the shell still runs it. Quoted text such as an answer with a ; in it is an argument, not syntax;
    an unclosed quote is treated as syntax, since the shell would read on past it."""
    quote, i = None, 0
    while i < len(cmd):
        ch = cmd[i]
        if ch == "\\" and quote != "'":
            i += 2
            continue
        if quote == "'":
            quote = None if ch == "'" else quote
        elif ch == "`" or cmd.startswith("$(", i):
            return True
        elif quote == '"':
            quote = None if ch == '"' else quote
        elif ch in "'\"":
            quote = ch
        elif ch in ";&|<>\n":
            return True
        i += 1
    return quote is not None


def role(event: dict) -> str:
    # A Harness Agent runs in a linked worktree, where the role hook writes nothing; its own settings set this instead.
    if os.environ.get("COORD_ROLE") in ("harness", "architect"):
        return os.environ["COORD_ROLE"]
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.role"
    return path.read_text().strip() if path.exists() else "dev"


def effort_slug(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.effort"
    return os.environ.get("COORD_EFFORT") or (path.read_text().strip() if path.exists() else "")


def plan_slug(event: dict) -> str:
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.plan"
    return os.environ.get("COORD_PLAN") or (path.read_text().strip() if path.exists() else "")


def keeps_cli(event: dict, cmd: str) -> bool:
    """A single coord command from a Session the bus does not show with a working MCP connection (an `mcp` record and its
    claimed current Session): it keeps the CLI, since refusing it would lock it out of every action."""
    if not COORD.match(cmd) or shell_syntax(cmd):
        return False
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
    try:
        from coordinator import identity
    except ImportError:
        return True
    return not identity.has_tools(event.get("session_id"))


def guard_planner(event: dict) -> None:
    tool, args = event.get("tool_name", ""), event.get("tool_input", {})
    if tool == "Bash":
        cmd = args.get("command", "").strip()
        if keeps_cli(event, cmd):
            return
        if shell_syntax(cmd) or WRITES.search(cmd) or not READ_ONLY.match(cmd):
            deny("A Planner's shell only reads: a single read-only command (ls, cat, grep, rg, find, git log/show/diff/status), with no pipes or redirection. "
                 "Use Read, Grep, and Glob for the rest, and the bus MCP tools (mcp__bus__plan_check, plan_ask, plan_guidance, plan_handoff) for your Plan.")
    elif tool in ("Edit", "Write", "NotebookEdit"):
        path = Path(args.get("file_path") or args.get("notebook_path", "")).resolve()
        folder = ROOT / "tmp" / "plans" / plan_slug(event)
        inside = plan_slug(event) and path.is_relative_to(folder)
        if not inside or path.name in SYSTEM_FILES or path.suffix.lower() not in PLAN_FILES:
            deny(f"A Planner writes only in {folder}: plan.json, notes, and mockups ({', '.join(sorted(PLAN_FILES))}); session.json and log.jsonl belong to the system.")
        if path == folder / "plan.json" and tool != "NotebookEdit" and (why := plan_refusal(path, tool, args)):
            deny(why)
    elif tool == "Artifact":
        if args.get("action", "publish") not in ARTIFACT_ACTIONS:
            deny(f"A Planner uses artifacts only to {', '.join(sorted(ARTIFACT_ACTIONS))} its designs.")
    elif tool == "Skill":
        if args.get("skill", "").split(":")[-1] not in DESIGN_SKILLS:
            deny(f"A Planner's skills are the design ones: {', '.join(sorted(DESIGN_SKILLS))}.")


def plan_refusal(path: Path, tool: str, args: dict) -> str:
    # The length cap and behavior-only rule are enforced on the text the save would leave, so a Plan breaking either is never written.
    if tool == "Write":
        text = args.get("content", "")
    else:
        old, current = args.get("old_string", ""), path.read_text() if path.exists() else ""
        if not old or old not in current:
            return ""
        text = current.replace(old, args.get("new_string", ""), -1 if args.get("replace_all") else 1)
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
    try:
        from coordinator import plans
    except ImportError as e:
        return f"The Plan rules cannot be checked ({e}); python3 on PATH must be 3.11 or newer."
    return plans.save_refusal(text)


def guard_harness(event: dict) -> None:
    tool, args = event.get("tool_name", ""), event.get("tool_input", {})
    if tool == "Bash":
        if HARNESS_BASH.search(args.get("command", "")):
            deny("The Harness Agent never pushes, installs for real (`coord -- install --check` only), or runs launchctl, npx skills, or chezmoi; the Overwatcher lands and installs.")
    elif tool in ("Edit", "Write", "NotebookEdit"):
        path = Path(args.get("file_path") or args.get("notebook_path", "")).resolve()
        if not any(path == ROOT / p or path.is_relative_to(ROOT / p) for p in HARNESS_PATHS):
            deny(f"The Harness Agent edits only {', '.join(HARNESS_PATHS)} in its checkout; code changes belong to the Maintainer.")


def guard_architect(event: dict) -> None:
    tool, args = event.get("tool_name", ""), event.get("tool_input", {})
    if tool == "Bash":
        cmd = args.get("command", "").strip()
        if keeps_cli(event, cmd):
            return
        if found := CLI.search(cmd):
            deny(f"Every action is a bus MCP tool, never the coord CLI: use {tool_for(found)} (its arguments are the command's own names; "
                 "your page's report_set, hold, decide, note, resolve, and journal act on the Architect page). " + MISSING)
        if shell_syntax(cmd) or WRITES.search(cmd) or not READ_ONLY.match(cmd):
            deny("The Architect's shell only reads: a single read-only command (ls, cat, grep, rg, find, git log/show/diff/status), with no pipes or redirection. "
                 "Every action is a bus MCP tool: mcp__bus__architect_save, doing, report_set, hold, decide, plan_list, plan_check, plan_review, efforts, link.")
    elif tool in ("Edit", "Write", "NotebookEdit"):
        path = Path(args.get("file_path") or args.get("notebook_path", "")).resolve()
        if path != ROOT / ARCHITECT_PATH:
            deny(f"The Architect edits only the Design Document, {ROOT / ARCHITECT_PATH}; code and every other file belong to the Maintainer.")
    elif tool == "Artifact":
        if args.get("action", "publish") not in ARTIFACT_ACTIONS:
            deny(f"The Architect uses artifacts only to {', '.join(sorted(ARTIFACT_ACTIONS))} its designs.")
    elif tool == "Skill":
        if args.get("skill", "").split(":")[-1] not in ARCHITECT_SKILLS:
            deny(f"The Architect's skills are the design ones: {', '.join(sorted(ARCHITECT_SKILLS))}.")


def tool_for(found: re.Match) -> str:
    return "mcp__bus__" + re.sub(r"[\s-]+", "_", found["command"])


def deny(reason: str) -> None:
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))
    sys.exit(0)


def guard(event: dict, who: str) -> None:
    if who == "planner":
        return guard_planner(event)
    if who == "harness":
        return guard_harness(event)
    if who == "architect":
        return guard_architect(event)
    tool, args = event.get("tool_name", ""), event.get("tool_input", {})
    if tool == "Bash":
        cmd = args.get("command", "").strip()
        if who == "overwatch":
            if not re.match(r"mise run coord -- ", cmd) or shell_syntax(cmd):
                deny("Overwatch only runs `mise run coord -- ...`; changes to this system go through the maintainer agent.")
        elif re.search(r"(^|[;&|(]\s*)herdr\s", cmd):
            deny("Coordinators drive agents through the bus MCP tools, not raw herdr: mcp__bus__brief, tell, approve, choose, screen; read and keys are the last resort.")
        elif (found := CLI.search(cmd)) and not keeps_cli(event, cmd):
            deny(f"Every action is a bus MCP tool, never the coord CLI: use {tool_for(found)} (its arguments are the command's own names). Only the Watcher, `mise run coord -- watch`, stays a command. " + MISSING)
    elif tool in ("Edit", "Write", "NotebookEdit"):
        if who == "overwatch":
            deny("Overwatch does not edit files.")
        path = Path(args.get("file_path") or args.get("notebook_path", "")).resolve()
        allowed = [ROOT / "tmp" / "efforts" / effort_slug(event), ROOT / "archetypes", ROOT / "roles"]
        if not any(path.is_relative_to(a) for a in allowed):
            deny("Coordinators only edit their effort files, archetypes/, and roles/. Repo work belongs to the agents.")


def contract_rules():
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
    try:
        from coordinator import contract as tools
    except ImportError as e:
        # Failing open would let the Overwatcher work unchecked, so a Guard that cannot read the contract refuses instead.
        deny(f"The Tool Contract cannot be checked ({e}); python3 on PATH must be 3.11 or newer. Nothing works until it is.")
    return tools


def replaced(event: dict) -> None:
    # PreToolUse, every tool: a Session that another Session has replaced as its agent may not act for it again.
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
    try:
        from coordinator import identity
    except ImportError:
        return
    if why := identity.refusal(event):
        deny(why)


def contract(event: dict, who: str) -> None:
    replaced(event)
    # PreToolUse: the Tool Contract binds only the Overwatcher, which may not work while anything in tools.toml is missing.
    if who == "overwatch" and (why := contract_rules().gate(ROOT, contract_state(event))):
        deny(why)


def contract_start(event: dict, who: str) -> None:
    # SessionStart (from the role hook): always recheck, and tell the Overwatcher what is missing.
    if who == "overwatch" and (why := contract_rules().check(ROOT, contract_state(event))):
        print(why)


def contract_state(event: dict) -> Path:
    return ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.contract.json"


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
        {"pretool": guard, "remind": remind, "contract": contract, "contract-start": contract_start}[sys.argv[1]](event, who)
