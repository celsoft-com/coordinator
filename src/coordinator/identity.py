"""How an agent gets and proves its identity: the bus registers it at launch and hands it a token, its Session claims
the ID at start, and every tool call from a Session the ID has since replaced is refused.

The token reaches the agent's Bash commands through its settings file's env and its MCP calls through its --mcp-config
file, or, for a Session started in this repo without one, through the pane's token file that the bus MCP server's
headersHelper in .mcp.json reads (.claude/hooks/bus-token); all are written mode 600 under tmp/bus/agents/.
"""
import json
import os
import re
import sys
from pathlib import Path

from coordinator import bus, readiness
from coordinator.effort import ROOT, Effort, agent_name

PYTHON = ROOT / ".venv" / "bin" / "python"
# Typing into another agent's pane is messaging outside the bus; only the bus wakes agents, and Dialogs are answered through coord.
TYPING = re.compile(r"\bherdr\s+(agent\s+(prompt|send-keys|send-text)|pane\s+send-(text|keys))\b|\btmux\s+send-keys\b")
OUTSIDE_BUS = ("Messages between agents go through the bus MCP tools only: mcp__bus__send to an agent you talk to "
               "(see mcp__bus__talks_to); typing into a pane is refused.")


def refusal(event: dict) -> str | None:
    """Why this tool call may not run: a replaced Session, a message typed into a pane instead of sent on the bus, or a change
    to the worktree of a worker that reported ready to land (readiness.py)."""
    if event.get("tool_name") == "Bash" and TYPING.search((event.get("tool_input") or {}).get("command", "")):
        return OUTSIDE_BUS
    return check(event.get("session_id")) or readiness.refusal(event, os.environ.get("COORD_AGENT_ID"))


def agents_dir() -> Path:
    return bus.DIR / "agents"


def lead_of(effort: Effort, lead: str | None = None) -> str:
    # Who an agent reports to: the agent it was spawned beside, else whoever runs its Effort.
    if lead:
        return lead
    return {"maintenance": "maintainer", "harness": "overwatch", "architect": "overwatch", "overwatch": "overwatch"}.get(effort.key[0]) or agent_name("coord", effort.slug)


def private(path: Path, data: dict) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(data, indent=2) + "\n")
    os.chmod(path, 0o600)
    return path


def mcp_config(agent_id: str, token: str) -> Path:
    server = {"type": "http", "url": f"http://127.0.0.1:{bus.PORT}/mcp", "headers": {"Authorization": f"Bearer {token}"}}
    return private(agents_dir() / f"{agent_id}.mcp.json", {"mcpServers": {"bus": server}})


def pane_token(pane: str, token: str) -> Path:
    # Read by .claude/hooks/bus-token, the headersHelper that gives a bare-started Session in this repo its bus tools.
    path = agents_dir() / "panes" / f"{pane}.token"
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(token + "\n")
    return path


def env(agent_id: str, token: str) -> dict[str, str]:
    return {"COORD_AGENT_ID": agent_id, "COORD_AGENT_TOKEN": token}


def hooks() -> dict:
    # A spawned agent works outside this repo, so its own settings carry the claim at start and the replaced-Session check.
    claim = {"hooks": [{"type": "command", "command": f"{json.dumps(str(PYTHON))} -m coordinator.identity claim"}]}
    guard = {"matcher": "*", "hooks": [{"type": "command", "command": f"{json.dumps(str(PYTHON))} -m coordinator.identity guard"}]}
    return {"SessionStart": [claim], "PreToolUse": [guard]}


def launch(agent_id: str, role: str, effort: str, lead: str | None, mcp: bool = True, **where) -> dict:
    """Register an agent the bus is about to start; returns its env, the extra claude args, and its token."""
    token = bus.call("agent.launch", id=agent_id, role=role, effort=effort, lead=lead, mcp=mcp, **where)["token"]
    if where.get("pane"):
        pane_token(where["pane"], token)
    return {"id": agent_id, "token": token, "env": env(agent_id, token),
            "args": ["--mcp-config", str(mcp_config(agent_id, token)), "--allowedTools", "mcp__bus"]}


def settings(agent_id: str, launched: dict) -> Path:
    """A settings file for an agent whose hooks come from this repo's own settings (Coordinators and Planners)."""
    return private(agents_dir() / f"{agent_id}.settings.json", {"env": launched["env"]})


def claim(agent_id: str, session: str | None, source: str = "startup") -> dict:
    if not session:
        return {"id": agent_id, "claimed": False}
    try:
        return bus.call("agent.claim", id=agent_id, session=session, source=source)
    except bus.Refused as e:
        return {"id": agent_id, "refused": str(e)}


def check(session: str | None) -> str | None:
    """Why this Session may not act, or None. A bus that cannot be reached refuses nothing, so tools never hang on it."""
    if not session:
        return None
    try:
        bus.get().call("identify", auth=(None, session))
    except bus.NoBus:
        return None
    except bus.Refused as e:
        return str(e)
    except Exception:
        return None
    return None


def has_tools(session: str | None) -> bool:
    """Whether this Session has the bus tools for certain (agent.tools): its agent's claimed current Session, `mcp` on its
    record, and the bus MCP stream opened under its newest launch token, which only a Session started since the server
    streamed list_changed does. Only then may the Guard refuse it the coord CLI: any other Session keeps the CLI, so it is
    never locked out of every action, even one connected before the stream existed, whose tool list never changes."""
    if not session:
        return False
    try:
        return bool(bus.get().call("agent.tools", session=session))
    except Exception:
        return False


def start_role(role: str, effort: str, event: dict, env_file: str | None) -> str:
    """SessionStart for the Sessions this repo's role hook knows (Overwatcher, Coordinators, Planners): register the ID
    if needed, claim it, and give the Session's Bash commands a fresh token. Returns a line for the Session."""
    agent_id = {"overwatch": "overwatch", "coordinator": agent_name("coord", effort)}.get(role) or agent_name("planner", effort.removeprefix("plan:"))
    session = event.get("session_id")
    # Sean starts these Sessions, or Herdr restores them bare without --mcp-config, so this repo's .mcp.json gives them the
    # bus tools, with the token written for their pane here.
    launched = launch(agent_id, role, effort, None if role == "overwatch" else "overwatch", pane=os.environ.get("HERDR_PANE_ID"), cwd=os.getcwd())
    result = claim(agent_id, session, event.get("source", "startup"))
    if "refused" in result:
        return f"STOP: {result['refused']}. Another Session holds this agent's ID; do nothing more."
    if env_file:
        with open(env_file, "a") as f:
            f.writelines(f"export {k}={v}\n" for k, v in launched["env"].items())
    return f"Your agent ID on the bus is {agent_id}."


def main() -> None:
    mode = sys.argv[1]
    if mode == "owner":
        # For the role hook: which Coordinator or Planner a Session restored without its env belongs to.
        return print(json.dumps(bus.call("owner", session=sys.argv[2]), separators=(", ", ": ")))
    event = json.load(sys.stdin)
    if mode == "claim":
        agent_id = os.environ.get("COORD_AGENT_ID")
        if agent_id and "refused" in (result := claim(agent_id, event.get("session_id"), event.get("source", "startup"))):
            print(f"STOP: {result['refused']}. Another Session holds this agent's ID; do nothing more.")
    elif mode == "guard":
        if why := refusal(event):
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": why}}))
    elif mode == "role":
        print(start_role(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "", event, os.environ.get("CLAUDE_ENV_FILE")))


if __name__ == "__main__":
    main()
