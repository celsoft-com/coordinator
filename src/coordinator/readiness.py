"""A worker's worktree is frozen from the moment it reports ready to land until its land runs (FAILURES.md, 2026-11-01, r28).

On 2026-11-01 a worker reported ready with ready_check passing, then started a rebase and a cherry-pick; a minute later its
land found the worktree mid-rebase on a detached head and was refused. So a passing ready_check on the worker's own
worktree marks it ready on the bus with the head it reported, and while that mark stands the worker's Guard refuses any
tool call that would change its branch or tree: a git command other than a read, and Edit, Write, or NotebookEdit on a
file in its worktree. The mark clears on a refused land, with why, or on its lead's (or the Overwatcher's) word with
`ready_clear`; the worker is told either way. A landed worker is retired, so its mark goes with it.

Approval rides on the mark (DESIGN.md, Landing: approval is bus state). Only the worker's lead approves it, at the head the
mark holds, recording that head and its commits inside the mark; so anything that clears or replaces the mark clears the
approval with it, and a land reads its head and commits from here, never from chat.
"""
import os
import re
import shlex
from pathlib import Path

from coordinator import bus
from coordinator.bus import Refused, op

# git commands that only read; any other changes the branch, the tree, or what git keeps for them.
READS = {"status", "log", "show", "diff", "rev-parse", "ls-files", "ls-tree", "blame", "describe", "merge-base", "cat-file", "shortlog",
         "grep", "rev-list", "show-ref", "for-each-ref", "name-rev", "whatchanged", "reflog", "help", "version"}
# Commands that only read with these first arguments (or none, where None is listed).
READ_FORMS = {"stash": {"list", "show"}, "worktree": {"list"}, "remote": {None, "-v", "show", "get-url"}, "config": {"--get", "--list", "-l"}}
BRANCH_READS = {"--show-current", "-a", "-r", "-v", "-vv", "--list", "--all", "--remotes"}
# git's own options that take the next word as their value.
GIT_VALUED = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}
EDITS = {"Edit": "file_path", "Write": "file_path", "NotebookEdit": "notebook_path", "MultiEdit": "file_path"}
SEGMENTS = re.compile(r"&&|\|\||[;|&\n()]")


def changing_git(command: str) -> list[str]:
    """Each git command in a shell command line that is not a read, as written."""
    found = []
    for segment in SEGMENTS.split(command):
        try:
            words = shlex.split(segment)
        except ValueError:
            words = segment.split()
        while words and ("=" in words[0] and not words[0].startswith("=") or words[0] in ("env", "command", "exec", "time", "sudo")):
            words = words[1:]
        if not words or os.path.basename(words[0]) != "git":
            continue
        rest = words[1:]
        while rest and rest[0].startswith("-"):
            option = rest.pop(0)
            if option in GIT_VALUED and rest:
                rest.pop(0)
        if not rest:
            continue
        sub, args = rest[0], rest[1:]
        if sub in READS or (sub in READ_FORMS and (args[0] if args else None) in READ_FORMS[sub]):
            continue
        if sub == "branch" and set(args) <= BRANCH_READS:
            continue
        found.append(" ".join(words))
    return found


def change(event: dict, worktree: str | None) -> str | None:
    """What in this tool call would change a worktree: a git command other than a read, or an edit to a file in it."""
    tool, given = event.get("tool_name"), event.get("tool_input") or {}
    if tool == "Bash":
        commands = changing_git(given.get("command", ""))
        return f"`{commands[0]}`" if commands else None
    if tool in EDITS and worktree and given.get(EDITS[tool]):
        path = Path(given[EDITS[tool]])
        if not path.is_absolute():
            path = Path(event.get("cwd") or worktree) / path
        if path.resolve().is_relative_to(Path(worktree).resolve()):
            return f"{tool} on {given[EDITS[tool]]}"
    return None


def refusal(event: dict, agent_id: str | None) -> str | None:
    """Why this tool call may not run: it would change the worktree of a worker marked ready. The bus is asked only for a call
    that would change something, and one it cannot answer refuses nothing."""
    tool = event.get("tool_name")
    if not agent_id or tool not in EDITS and not (tool == "Bash" and change(event, None)):
        return None
    try:
        record = bus.call("agent.get", id=agent_id) or {}
    except Exception:
        return None
    mark = record.get("ready")
    if not mark or not (what := change(event, record.get("worktree") or record.get("cwd"))):
        return None
    return (f"Your worktree is frozen: you reported ready to land at head {mark['head'][:12]} ({mark['at']}), so nothing may change "
            f"its branch or tree until it lands ({what} would). If it needs a change, ask your lead to clear the mark with "
            "mcp__bus__ready_clear naming why, then report ready again with a new ready_check; a refused land clears it too.")


def mark(agent: str, head: str) -> dict:
    return bus.call("agent.ready", id=agent, head=head)


def clear(agent: str, why: str) -> dict | None:
    """Lift the mark, telling the worker why; None when it had none."""
    return bus.call("agent.unready", id=agent, why=why)


def approve(agent: str, head: str, commits: list[dict], by: str | None = None) -> dict:
    """by names the lead when the system makes the call for it (the ready_approve tool, which checked who its caller leads)."""
    return bus.call("agent.approve", id=agent, head=head, commits=commits, by=by)


def approval(agent: str) -> dict | None:
    """The lead's approval of the worker at its ready head (head, commits, by, at), or None."""
    return ((bus.call("agent.get", id=agent) or {}).get("ready") or {}).get("approval")


def _agent(state: dict, id: str) -> dict:
    if not (agent := state.get("agents", {}).get(id)):
        raise Refused(f"no agent {id} on the bus")
    return agent


@op("agent.ready")
def _ready(state, caller, id, head):
    """A worker reported ready to land at head: its worktree is frozen until its land runs. Only the worker itself, through
    ready_check, or the system."""
    agent = _agent(state, id)
    if caller and caller["id"] != id:
        raise Refused(f"only {id} marks itself ready, through ready_check")
    from coordinator.effort import now
    agent["ready"] = {"head": head, "at": now()}
    return {"id": id, "ready": agent["ready"]}


@op("agent.approve")
def _approve(state, caller, id, head, commits, by=None):
    """The worker's lead approves it to land at head, which must be the head the bus marks it ready at; the approval records the
    head and its commits inside the mark. Only its lead (or the system); never the worker, and never anyone else."""
    agent = _agent(state, id)
    lead = agent.get("lead")
    if caller and caller["id"] != lead:
        raise Refused(f"{caller['id']} may not approve {id}: only its lead, {lead}, approves it to land")
    if not (mark := agent.get("ready")):
        raise Refused(f"{id} is not marked ready; it runs ready_check on its own worktree and reports ready before it is approved")
    if mark["head"] != head:
        raise Refused(f"{id} is marked ready at {mark['head'][:12]}, not {head[:12]}; approve the head its ready_check reported")
    from coordinator.effort import now
    mark["approval"] = {"head": head, "commits": commits, "by": caller["id"] if caller else by or "system", "at": now()}
    return {"id": id, "approval": mark["approval"]}


@op("agent.unready")
def _unready(state, caller, id, why):
    """Lift a worker's ready mark, telling it why: the system (a refused land), the Overwatcher, or the worker's lead; never the
    worker. None when it has none, or the bus does not know it."""
    if not (agent := state.get("agents", {}).get(id)):
        return None
    if caller and caller["role"] != "overwatch" and caller["id"] != agent.get("lead"):
        raise Refused(f"{caller['id']} may not clear {id}'s ready mark: only the Overwatcher or {id}'s lead, {agent.get('lead')}, may")
    if not why or not why.strip():
        raise Refused("name why the ready mark is cleared; the worker is told")
    if not (was := agent.pop("ready", None)):
        return None
    from coordinator import routing
    routing.deliver(state, id, {"from": caller["id"] if caller else "bus", "type": "ready-cleared",
                                "text": f"Your ready mark (head {was['head'][:12]}){' and its approval' if was.get('approval') else ''} is cleared, so your worktree may change again: {why}. "
                                        "Run ready_check and report ready again with its new report once it is fixed."})
    return {"id": id, "cleared": was, "why": why}
