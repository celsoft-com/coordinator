import json
import sys
from pathlib import Path

from coordinator import architect, identity, launch
from coordinator.agents import DESIGN, TERMS
from coordinator.effort import ARCHITECT_TOKEN, ROOT, Effort

REREAD = "Re-read your repo's AGENTS.md and CLAUDE.md before any design decision; compaction dropped what you read of them earlier."


def context(effort: Effort, name: str) -> str:
    member = effort.roster.get(name, {})
    parts = [f"Coordinator reminder after compaction: you are {name} in the {effort.slug} Effort.", REREAD, DESIGN, TERMS]
    if name == "maintainer":
        parts.append(QUEUE)
    if member.get("focus"):
        parts.append(f"Current Task: {member['focus']}")
    if member.get("handoff") and Path(member["handoff"]).exists():
        parts.append("# Handoff Note from your previous Session\n" + Path(member["handoff"]).read_text().strip())
    if member.get("brief"):
        parts.append("# Your role\n" + (ROOT / member["brief"]).read_text().strip())
    orders = effort.dir / "orders.md"
    if orders.exists():
        parts.append("# Orders\n" + orders.read_text().strip())
    if effort.token == ARCHITECT_TOKEN:
        parts.append(architect.recall())
    return "\n\n".join(parts)


# Every lead's work waits on the bus, never in a scratchpad a fresh Session cannot find (workqueue.py).
QUEUE = "Your Work Queue is on the bus: read it now with mcp__bus__work_list and carry on in its order; keep it current with the work_ tools."


def start_text(name: str) -> str:
    return f"You are {name}. {DESIGN} Reach the bus only through its MCP tools (mcp__bus__*)." + (f" {QUEUE}" if name == "maintainer" else "")


def settings_file(effort: Effort, name: str, role: str, env: dict[str, str] | None = None, remote_control: bool = True) -> Path:
    python = ROOT / ".venv" / "bin" / "python"
    command = f"{json.dumps(str(python))} -m coordinator.recall {json.dumps(effort.token)} {json.dumps(name)}"
    path = effort.dir / "agents" / f"{name}.settings.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    hook = {"matcher": "compact", "hooks": [{"type": "command", "command": command}]}
    start = {"matcher": "startup|resume", "hooks": [{"type": "command", "command": f"{command} --start"}]}
    # Agents must never keep effort guidance in Claude auto memory, where it would outlive the effort.
    own = identity.hooks()
    hooks = {"SessionStart": [hook, launch.hook_entry(role, None, remote_control), start, *own["SessionStart"]], "PreToolUse": own["PreToolUse"]}
    if role == "maintainer":
        # Its Maintenance Efforts' Status Reports are checked whenever it stops, as a Coordinator's are.
        hooks["Stop"] = [{"hooks": [{"type": "command", "command": f"{json.dumps(str(python))} -m coordinator.hook --role maintainer"}]}]
    settings = {"autoMemoryEnabled": False, "hooks": hooks, "env": dict(env or {})}
    if role in ("harness", "architect"):
        # The Guard knows these roles by this, which survives a resume: a Harness Agent's worktree Session gets no role file,
        # and the Architect's Session in the main checkout must not be taken for the Overwatcher.
        settings["env"]["COORD_ROLE"] = role
    # The env carries the agent's bus token, so only Sean's user may read the file.
    return identity.private(path, settings)


def agents_md_unimported(repo: str) -> bool:
    root = Path(repo)
    claude = root / "CLAUDE.md"
    return (root / "AGENTS.md").exists() and claude.exists() and "@AGENTS.md" not in claude.read_text()


def main() -> None:
    token, name = sys.argv[1:3]
    # At start or resume the Session has its brief already; it is reminded only of the design convention and the bus.
    text = start_text(name) if "--start" in sys.argv else context(Effort.current(token), name)
    # Every Session on the Architect page rereads the Design Document; at its first start it is not on the Roster yet.
    if "--start" in sys.argv and token == ARCHITECT_TOKEN:
        text += "\n\n" + architect.recall()
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": text}}))


if __name__ == "__main__":
    main()
