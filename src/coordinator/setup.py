"""Where every agent the bus starts gets its place: the one module that makes Herdr spaces and worktrees.

The agent is requested on the bus first, which takes its slot and puts it in its setting-up state; each space, pane, and
worktree made for it is recorded on its record, and a setup that fails leaves it failed with the reason.
"""
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path

from coordinator import bus, herdr
from coordinator.effort import ROOT, Effort, check_name

WORKTREE_ADD = Path(
    os.environ.get("COORD_WORKTREE_ADD", ROOT / "harness" / "skills" / "git-workflow" / "mise-tasks" / "worktree-add")
).expanduser()
# Roles that share a slot: at most CAPACITY in lifecycle at once (lifecycle.CAPACITY), the rest one each.
SLOTS = {"maintenance": "maintenance", "harness": "harness", "maintainer": "maintainer", "architect": "architect"}
# How long a start may take to show an agent in its pane before it counts as never having come up.
START_SECONDS = 300
# How long a new pane's shell may take to reach its prompt (mise makes a fresh worktree's .venv first); Herdr starts an
# agent only in a pane at its prompt.
PROMPT_SECONDS = 60
# How long a start watches its new pane before trusting it stays: on 2026-10-31 a first spawn's pane was closed about 20
# seconds after its Launch Check passed (the old LaunchAgent Reaper took the fresh Session as idle since the epoch,
# FAILURES.md); a pane lost later is caught when its agent is next told anything (cli.revive starts it in a new pane).
STAY_SECONDS = 10


def main_checkout(path: str) -> str:
    proc = subprocess.run(["git", "-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"], capture_output=True, text=True)
    return str(Path(proc.stdout.strip()).parent) if proc.returncode == 0 else path


def open_checkout(cwd: str, label: str) -> tuple[str, str]:
    # Open a checkout where Herdr shows it under its repo: a tab in its existing workspace, else a linked worktree workspace.
    if workspace := herdr.checkout_workspace(herdr.snapshot(), cwd):
        return herdr.create_tab(workspace, cwd, label, {})
    if (main := main_checkout(cwd)) != cwd:
        return herdr.open_worktree(main, cwd, label)
    return herdr.create_workspace(cwd, label)


def git_root(path: str) -> str:
    proc = subprocess.run(["git", "-C", path, "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    return proc.stdout.strip() if proc.returncode == 0 else path


def settle_gone(agent_id: str) -> None:
    """An agent the bus still has in its lifecycle whose pane has no agent left exited without telling it. One still
    starting has no agent in its pane yet, so it never counts as exited; only a start older than START_SECONDS that
    never came up is settled, as failed."""
    agent = bus.call("agent.get", id=agent_id)
    if not agent or agent.get("lifecycle") not in ("starting", "running", "stopping") or herdr.agent_by_pane(agent.get("pane") or ""):
        return
    if agent["lifecycle"] == "starting":
        since = agent.get("lifecycle_at")
        if not since or time.time() - datetime.fromisoformat(since).timestamp() < START_SECONDS:
            return
        bus.call("agent.state", id=agent_id, to="failed", why="its start never came up in Herdr")
        bus.call("failure.raise", agent=agent_id, kind="start", text=f"{agent_id} never came up: still starting after {START_SECONDS // 60} minutes with no agent in its pane")
        return
    bus.call("agent.state", id=agent_id, to="exited", why="Herdr shows no agent in its pane")
    bus.call("failure.raise", agent=agent_id, kind="exited", text=f"{agent_id} exited without being stopped: Herdr shows no agent in its pane")


def space(effort: Effort, name: str, role: str, lead: str, repo: str, worktree: str | None = None, base: str | None = None,
          beside: dict | None = None) -> dict:
    """Request the agent on the bus, then make its pane: beside another agent, in a new worktree, or in the checkout."""
    from coordinator import launch
    check_name(name)
    settle_gone(name)
    slot = SLOTS.get(role)
    bus.call("agent.request", id=name, role=launch.role_of({"role": role}), effort=effort.token, slot=slot, lead=lead, repo=repo,
             running=running(slot) if slot else None)
    try:
        workspace = None
        if beside:
            repo, cwd, mode = beside["repo"], beside["cwd"], beside["mode"]
            pane_id = herdr.split(beside["pane_id"], cwd)
        else:
            repo = git_root(repo)
            label = f"{effort.slug}:{Path(repo).name}"
            if worktree:
                cmd = ["mise", "run", str(WORKTREE_ADD), repo, worktree, *([base] if base else [])]
                cwd = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.strip().splitlines()[-1]
                workspace, pane_id = herdr.open_worktree(repo, cwd, f"{label}:{worktree}")
                mode = f"worktree:{worktree}"
            else:
                cwd, mode = repo, "main"
                _, pane_id = open_checkout(repo, label)
    except Exception as e:
        bus.call("agent.state", id=name, to="failed", why=f"setup failed: {e}")
        bus.call("failure.raise", agent=name, kind="setup", text=f"setting up {name} failed: {e}")
        raise
    bus.call("agent.update", id=name, pane=pane_id, cwd=cwd, repo=repo, workspace=workspace, **({"worktree": cwd, "branch": worktree} if worktree else {}))
    return {"repo": repo, "cwd": cwd, "mode": mode, "pane_id": pane_id, "workspace": workspace}


def ready(pane_id: str, wait: float = PROMPT_SECONDS) -> None:
    """Wait for a pane the setup made to reach its shell prompt, where Herdr can start an agent; a fresh worktree's shell
    runs mise's .venv creation first, and a start made before it is done fails (2026-11-01, FAILURES.md)."""
    deadline = time.monotonic() + wait
    while not herdr.bare_shell(pane_id):
        if time.monotonic() >= deadline:
            procs = herdr.call("pane", "process-info", "--pane", pane_id)["process_info"]["foreground_processes"]
            raise herdr.HerdrError(f"pane {pane_id} was not at its shell prompt after {wait:g} seconds "
                                   f"(running {', '.join(p['name'] for p in procs) or 'nothing'})")
        time.sleep(0.5)


def stays(pane_id: str, wait: float | None = None) -> bool:
    """Whether a pane an agent was just started in is still open after wait seconds (STAY_SECONDS by default); False the
    moment Herdr has lost it."""
    deadline = time.monotonic() + (STAY_SECONDS if wait is None else wait)
    while herdr.pane_open(pane_id):
        if time.monotonic() >= deadline:
            return True
        time.sleep(0.5)
    return False


def repane(name: str, cwd: str, label: str) -> tuple[str, str]:
    """A new pane at its shell prompt in an agent's checkout, for one whose pane Herdr closed: a tab in the checkout's
    workspace, or that workspace opened again; recorded on its bus record. Returns its workspace and pane."""
    _, pane_id = open_checkout(cwd, label)
    workspace = herdr.workspace_of(pane_id)
    bus.call("agent.update", id=name, pane=pane_id, workspace=workspace)
    ready(pane_id)
    return workspace, pane_id


def undo(name: str, placed: dict, error: BaseException) -> str:
    """A start that failed after its space was made: the agent goes to failed with why (freeing its slot), its lead hears
    of it as a Failure, and the space goes too when nothing was done in it, so a retry needs no retire. Returns what
    happened, as one line for the caller to show."""
    why = str(error) if isinstance(error, (herdr.HerdrError, SystemExit)) else f"{type(error).__name__}: {error}"
    bus.call("agent.state", id=name, to="failed", why=f"start failed: {why}")
    bus.call("failure.raise", agent=name, kind="start", text=f"starting {name} failed after setup: {why}")
    try:
        cleaned = clear(placed)
    except (herdr.HerdrError, OSError) as e:
        cleaned = f"its space could not be removed ({e}): pane {placed['pane_id']}, {placed['cwd']}"
    return f"{name} did not start: {why}. It is failed and its slot is free; {cleaned}"


def clear(placed: dict) -> str:
    branch = placed["mode"].removeprefix("worktree:") if placed["mode"].startswith("worktree:") else None
    if branch:
        if unsaved := work_in(placed["cwd"], branch):
            return f"its worktree {placed['cwd']} is kept, since it has {unsaved}"
        if placed.get("workspace"):
            herdr.call("worktree", "remove", "--workspace", placed["workspace"], "--force")
        else:
            subprocess.run(["git", "-C", placed["repo"], "worktree", "remove", "--force", placed["cwd"]], capture_output=True, check=True)
        subprocess.run(["git", "-C", placed["repo"], "branch", "-D", branch], capture_output=True, check=True)
        return f"its worktree and branch {branch} were removed"
    if herdr.bare_shell(placed["pane_id"]):
        herdr.call("pane", "close", placed["pane_id"])
        return f"its pane {placed['pane_id']} was closed"
    return f"its pane {placed['pane_id']} is kept, since it is not at a bare shell"


def work_in(cwd: str, branch: str) -> str:
    """What a worktree holds beyond a fresh checkout: commits on its branch no other branch has, or uncommitted files."""
    def git(*args):
        return subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, check=True).stdout.strip()
    commits = int(git("rev-list", "--count", "HEAD", "--not", f"--exclude={branch}", "--branches") or 0)
    dirty = git("status", "--porcelain")
    return " and ".join(([f"{commits} commit(s) of its own"] if commits else []) + (["uncommitted files"] if dirty else []))


def running(slot: str) -> list[str]:
    """Panes where Herdr still shows an agent of this slot that left its lifecycle, such as a released worker."""
    from coordinator.lifecycle import ENDED, of_slot
    return [a["pane"] for a in bus.read(["agents"], {}).values()
            if of_slot(a, slot) and a.get("lifecycle") in ENDED and a.get("lifecycle") != "retired" and a.get("pane") and herdr.agent_by_pane(a["pane"])]


def holding(slot: str) -> list[str]:
    return bus.call("slot.show", slot=slot, running=running(slot))["holding"]


def end(agent_id: str, to: str, why: str = "") -> None:
    """Record an agent leaving its lifecycle (stopped, exited, released, retired); one the bus never knew is skipped."""
    if bus.call("agent.get", id=agent_id):
        try:
            bus.call("agent.state", id=agent_id, to=to, why=why)
        except bus.Refused:
            pass


def tab(name: str, role: str, effort: str, lead: str, label: str, env: dict[str, str], workspace: str) -> tuple[str, str]:
    """A Coordinator's or Planner's own tab in the Overwatcher's workspace, requested on the bus first."""
    check_name(name)
    settle_gone(name)
    bus.call("agent.request", id=name, role=role, effort=effort, lead=lead, cwd=str(ROOT))
    try:
        tab_id, pane_id = herdr.create_tab(workspace, str(ROOT), label, env)
    except Exception as e:
        bus.call("agent.state", id=name, to="failed", why=f"setup failed: {e}")
        bus.call("failure.raise", agent=name, kind="setup", text=f"setting up {name} failed: {e}")
        raise
    bus.call("agent.update", id=name, pane=pane_id, tab=tab_id)
    return tab_id, pane_id
