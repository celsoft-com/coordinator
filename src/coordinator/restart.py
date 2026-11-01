"""Shutting the whole system down and starting it again, with every agent back at work.

`shutdown` marks each running agent to be brought back, ends its Session cleanly, and stops the web server last.
`start` starts the web server (which takes the bus), adopts any agent running without the bus knowing it, and brings
back every agent marked at shutdown or left running by a reboot: in its own pane when Herdr kept it, else in a new one,
resuming its own Session with the full launch flags, then briefs it to carry on. The Overwatcher is Sean's, never
restarted here; Sean's stops (a stopped Effort), Reaped Agents, and agents out of their Lifecycle stay as they are.
"""
import os
import subprocess
import sys
import time
from pathlib import Path

from coordinator import agents, bus, ending, herdr, identity, launch, messages, plans, setup
from coordinator.effort import Effort, agent_name, now

RESUMED = ("The whole system was restarted and this Session resumed. Check git status and your Task, read your bus inbox, "
           "then carry on from where you were; if you were waiting on something, say what and stop.")
BACK = ("starting", "running", "stopping")
RESTARTED = ("You were restarted in place, resuming this Session, so you now have the bus MCP tools from .mcp.json. "
             "Read your bus inbox with mcp__bus__inbox, then carry on from where you were.")
# How long the Overwatcher's turn may run on after asking for its restart before the restart gives up.
TURN_SECONDS = 600
# The detached restart's stdout and stderr, so a restart that dies leaves a trace beyond its bus Failure.
RESTART_LOG = bus.MAIN / "tmp" / "restart" / "overwatcher.log"


def all_agents() -> dict[str, dict]:
    return bus.read(["agents"], {})


def shutdown() -> dict:
    stopped, errors = [], {}
    for agent_id, agent in all_agents().items():
        if agent["role"] == "overwatch" or agent.get("lifecycle") not in BACK:
            continue
        bus.call("agent.mark", id=agent_id, restore=True)
        try:
            ending.end(agent.get("pane"), agent_id, "stopped", "system shutdown")
        except (agents.AgentError, herdr.HerdrError) as e:
            errors[agent_id] = str(e)
            setup.end(agent_id, "stopped", "system shutdown")
        stopped.append(agent_id)
    bus.write(["system", "shutdown"], {"at": now(), "agents": stopped})
    from coordinator import server
    try:
        # Kept running while a Landing is under way, never cut off midway; `web stop` once it ends.
        stopped_web = server.stop()
    except SystemExit as refused:
        stopped_web = str(refused)
    return {"stopped": stopped, **({"errors": errors} if errors else {}), "web": stopped_web}


def expected():
    """Every agent the system started that should be on the bus: Coordinators, Planners, and Roster agents, each as
    (agent ID, role, Effort token, lead, pane, where)."""
    for slug in Effort.all():
        yield agent_name("coord", slug), "coordinator", slug, "overwatch", Effort(slug).settings.get("coordinator_pane"), {}
    for slug in plans.all_slugs():
        yield plans.name(slug), "planner", f"plan:{slug}", "overwatch", plans.session(slug).get("pane_id"), {}
    for effort in Effort.every():
        for name, m in effort.roster.items():
            yield (name, launch.role_of(m), effort.token, identity.lead_of(effort, m.get("lead")), m.get("pane_id"),
                   {"cwd": m.get("cwd"), "kind": m.get("kind", "claude")})


def register(agent_id: str, role: str, effort: str, lead: str | None, pane: str | None, live: dict, **where) -> None:
    # A Session running without the bus knowing it is registered under its ID, with the Session it already has.
    identity.launch(agent_id, role, effort, lead, mcp=False, pane=pane, **where)
    identity.claim(agent_id, (live[pane].get("agent_session") or {}).get("value"))


def adopt() -> list[str]:
    """Register every Roster agent, Coordinator, and Planner running in Herdr that the bus does not know yet."""
    live = {a["pane_id"]: a for a in herdr.agents()}
    known = all_agents()
    adopted = []
    for agent_id, role, effort, lead, pane, where in expected():
        if agent_id not in known and pane in live:
            register(agent_id, role, effort, lead, pane, live, **where)
            adopted.append(agent_id)
            known[agent_id] = {}
    return adopted


def bare(pane: str) -> bool:
    # Herdr restores a pane after a reboot as a bare `claude --resume`, without the identity and flags the bus launched it with.
    argv = launch.claude_argv(pane)
    return bool(argv) and "--mcp-config" not in argv


def due(agent: dict, live: dict) -> bool:
    if agent["role"] == "overwatch" or agent.get("kind", "claude") != "claude":
        return False
    if agent.get("restore"):
        return True
    # A reboot ends every Session without a shutdown: one the bus still has in its Lifecycle is back only if its pane runs it fully.
    # Only an agent the bus launched with its flags can lose them; one it adopted never had them and is left running.
    return agent.get("lifecycle") in BACK and (agent.get("pane") not in live or (agent.get("mcp") and bare(agent["pane"])))


def bring_back(agent: dict, live: dict, brief: str = RESUMED, workspace: str | None = None) -> str:
    """Start one agent again, resuming its Session with its full flags; returns where it runs. A Coordinator or Planner
    needing a new tab gets it in workspace (the Overwatcher's, by default from this Session's own env)."""
    from coordinator import cli
    agent_id, session, pane = agent["id"], agent.get("session"), agent.get("pane")
    if pane in live:
        ending.end(pane)
    if agent["role"] == "coordinator":
        effort = Effort(agent["effort"])
        if effort.settings.get("stopped"):
            return "stopped by Sean"
        effort.update_settings(session_id=session or effort.settings.get("session_id"))
        cli.cmd_launch(_ns(slug=effort.slug, effort=None, brief=brief, workspace=workspace))
        return (bus.call("agent.get", id=agent_id) or {}).get("pane")
    if agent["role"] == "architect":
        # Never resumed, and never brought back as a meeting nobody asked for: its queue work waits again for a fresh Architect
        # the Architect Queue starts, and a meeting is Sean's to start again.
        bus.call("architect.requeue", why="the system restarted")
        setup.end(agent_id, "exited", "the system restarted; an Architect is never resumed")
        return "its work waits in the Architect Queue for a fresh Architect"
    if agent["role"] == "planner":
        slug = agent["effort"].removeprefix("plan:")
        where = cli.start_planner(slug, resume=session, workspace=workspace)
        messages.brief(agent_id, brief)
        return where
    effort = Effort.current(agent["effort"])
    member = effort.roster.get(agent_id)
    if not member:
        return "not on its Roster"
    if pane not in live and not _pane_exists(pane):
        _, pane = setup.open_checkout(member["cwd"], f"{effort.slug}:{Path(member.get('repo') or member['cwd']).name}")
        effort.update_member(agent_id, pane_id=pane)
    cli.start_in_pane(effort, agent_id, pane, "claude", member.get("role"), resume=session, lead=member.get("lead"), cwd=member.get("cwd"))
    cli.record_session(effort, agent_id)
    messages.brief(agent_id, brief)
    return pane


def _pane_exists(pane: str | None) -> bool:
    if not pane:
        return False
    try:
        herdr.call("pane", "get", pane)
        return True
    except herdr.HerdrError:
        return False


def _ns(**fields):
    import argparse
    return argparse.Namespace(**fields)


def restore() -> dict:
    live = {a["pane_id"]: a for a in herdr.agents()}
    back, errors = {}, {}
    for agent_id, agent in all_agents().items():
        if not due(agent, live):
            continue
        try:
            back[agent_id] = bring_back(agent, live)
        except (SystemExit, Exception) as e:
            errors[agent_id] = str(e)
            setup.end(agent_id, "failed", f"restart failed: {e}")
            bus.call("failure.raise", agent=agent_id, kind="restart", text=f"bringing {agent_id} back after a restart failed: {e}")
        bus.call("agent.mark", id=agent_id, restore=False)
    return {"back": back, **({"errors": errors} if errors else {})}


def start(port: int) -> dict:
    from coordinator import server
    served = server.start(port)
    return {"web": served, "adopted": adopt(), **restore()}


def overwatcher_later() -> dict:
    """The Overwatcher asked to restart in place: a detached process waits for its turn to end, then restarts it."""
    me = bus.call("agent.get", id="overwatch") or {}
    pane, session = me.get("pane"), me.get("session")
    if not pane or not session:
        raise SystemExit("the bus knows no pane and Session for the Overwatcher, so it cannot be resumed in place")
    # As the system, not the Overwatcher: its token belongs to the Session being ended.
    env = {k: v for k, v in os.environ.items() if not k.startswith(("COORD_AGENT", "COORD_EFFORT", "COORD_PLAN"))}
    RESTART_LOG.parent.mkdir(parents=True, exist_ok=True)
    with RESTART_LOG.open("a") as log:
        log.write(f"--- {now()} restarting the Overwatcher in {pane}, Session {session}\n")
        log.flush()
        subprocess.Popen([sys.executable, "-c", f"from coordinator import restart; restart.overwatcher_now({pane!r}, {session!r})"],
                         cwd=bus.MAIN, env=env, start_new_session=True, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
    return {"restart": "queued for when this turn ends", "pane": pane, "session": session, "log": str(RESTART_LOG)}


def overwatcher_now(pane: str, session: str, wait: float = TURN_SECONDS, sleep=time.sleep) -> str:
    """Exit the Overwatcher once its turn has ended, then resume its own Session in its own pane with its launch flags."""
    try:
        sleep(3)
        deadline = time.time() + wait
        while agents.status(pane) not in ("idle", "done") or not agents.at_prompt(pane):
            if time.time() > deadline:
                raise agents.AgentError(f"its turn did not end within {wait / 60:.0f} minutes")
            sleep(2)
        ending.end(pane)
        herdr.start_agent("overwatch", pane, "claude", launch.claude_args("overwatch", resume=session), force=True)
        messages.brief("overwatch", RESTARTED)
        return pane
    except (SystemExit, Exception) as e:
        bus.call("failure.raise", agent="overwatch", kind="restart", text=f"restarting the Overwatcher in place failed: {e}")
        raise
