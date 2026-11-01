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
from coordinator.effort import ROOT, Effort

WORKTREE_ADD = Path(
    os.environ.get("COORD_WORKTREE_ADD", ROOT / "harness" / "skills" / "git-workflow" / "mise-tasks" / "worktree-add")
).expanduser()
# Roles that share a slot: at most CAPACITY in lifecycle at once (lifecycle.CAPACITY), the rest one each.
SLOTS = {"maintenance": "maintenance", "harness": "harness", "maintainer": "maintainer", "architect": "architect"}
# How long a start may take to show an agent in its pane before it counts as never having come up.
START_SECONDS = 300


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
