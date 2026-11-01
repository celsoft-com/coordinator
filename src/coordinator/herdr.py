import json
import subprocess

from coordinator import bus


class HerdrError(RuntimeError):
    pass


NOT_IDLE = "agent_not_idle"


def run(*args: str) -> str:
    proc = subprocess.run(["herdr", *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise HerdrError(proc.stderr.strip() or proc.stdout.strip())
    return proc.stdout


def call(*args: str) -> dict:
    out = run(*args).strip()
    return json.loads(out).get("result", {}) if out else {}


def agents() -> list[dict]:
    return call("agent", "list")["agents"]


def snapshot() -> dict:
    return call("api", "snapshot")["snapshot"]


def space_names(snap: dict) -> dict[str, str]:
    mains = {
        w["worktree"]["repo_key"]: w.get("label")
        for w in snap["workspaces"]
        if w.get("worktree") and not w["worktree"]["is_linked_worktree"]
    }
    names = {}
    for w in snap["workspaces"]:
        tree = w.get("worktree") or {}
        if tree.get("is_linked_worktree"):
            space = mains.get(tree["repo_key"]) or tree.get("repo_name")
            names[w["workspace_id"]] = " · ".join(filter(None, [space, w.get("label")]))
        else:
            names[w["workspace_id"]] = w.get("label") or ""
    return {a["pane_id"]: names.get(a["workspace_id"], "") for a in snap["agents"]}


def space_name(target: str) -> str | None:
    snap = snapshot()
    pane = next((a["pane_id"] for a in snap["agents"] if target in (a["pane_id"], a.get("name"))), None)
    return space_names(snap).get(pane)


def agent_by_pane(pane_id: str) -> dict | None:
    return next((a for a in agents() if a["pane_id"] == pane_id), None)


def first_pane(workspace_id: str) -> str:
    return call("pane", "list", "--workspace", workspace_id)["panes"][0]["pane_id"]


def create_workspace(cwd: str, label: str, env: dict[str, str] | None = None) -> tuple[str, str]:
    args = ["workspace", "create", "--cwd", cwd, "--label", label, "--no-focus"]
    for k, v in (env or {}).items():
        args += ["--env", f"{k}={v}"]
    result = call(*args)
    return result["workspace"]["workspace_id"], result["root_pane"]["pane_id"]


def create_tab(workspace_id: str, cwd: str, label: str, env: dict[str, str]) -> tuple[str, str]:
    args = ["tab", "create", "--workspace", workspace_id, "--cwd", cwd, "--label", label, "--no-focus"]
    for k, v in env.items():
        args += ["--env", f"{k}={v}"]
    result = call(*args)
    return result["tab"]["tab_id"], result["root_pane"]["pane_id"]


def open_worktree(source: str, path: str, label: str) -> tuple[str, str]:
    result = call("worktree", "open", "--cwd", source, "--path", path, "--label", label, "--no-focus")
    workspace_id = result["workspace"]["workspace_id"]
    return workspace_id, first_pane(workspace_id)


SHELLS = {"zsh", "bash", "fish", "sh"}


def checkout_workspace(snap: dict, cwd: str) -> str | None:
    return next((w["workspace_id"] for w in snap["workspaces"] if (w.get("worktree") or {}).get("checkout_path") == cwd), None)


def bare_shell(pane_id: str) -> bool:
    procs = call("pane", "process-info", "--pane", pane_id)["process_info"]["foreground_processes"]
    return bool(procs) and all(p["name"] in SHELLS for p in procs) and not agent_by_pane(pane_id)


def move_to_workspace(pane_id: str, workspace_id: str) -> str:
    return call("pane", "move", pane_id, "--new-tab", "--workspace", workspace_id, "--no-focus")["move_result"]["pane"]["pane_id"]


def pane_open(pane_id: str) -> bool:
    """Whether Herdr still has this pane, with or without an agent in it."""
    try:
        call("pane", "get", pane_id)
        return True
    except HerdrError:
        return False


def workspace_of(pane_id: str) -> str:
    return call("pane", "get", pane_id)["pane"]["workspace_id"]


def run_in(pane_id: str, command: str) -> None:
    call("pane", "run", pane_id, command)


def split(pane_id: str, cwd: str) -> str:
    return call("pane", "split", pane_id, "--direction", "down", "--cwd", cwd, "--no-focus")["pane"]["pane_id"]


class StartRefused(HerdrError):
    pass


START_SECONDS = 60
SERVER_DOWN = "the web server is down, so no agent may start; the Overwatcher brings it back with `coord start`, then try again"


def start_agent(name: str, pane_id: str, kind: str, agent_args: list[str], force: bool = False) -> dict:
    """Start an agent in a pane, always through the web server, which refuses it at the Soft Limit; with the server down nothing starts.

    force is the Throttle's restart of the Overwatcher alone: it starts here, needing neither the server nor memory under the limit.
    """
    if force:
        return _start(name, pane_id, kind, agent_args)
    try:
        outcome = bus.call("agent.start", agent=name, pane=pane_id, kind=kind, args=agent_args)
    except (bus.Busy, bus.ServerDown) as e:
        raise StartRefused(not_served(e))
    if "refused" in outcome:
        raise StartRefused(outcome["refused"])
    if "error" in outcome:
        raise HerdrError(outcome["error"])
    return outcome["started"]


def _start(name: str, pane_id: str, kind: str, agent_args: list[str]) -> dict:
    args = ["agent", "start", name, "--kind", kind, "--pane", pane_id, "--timeout", str(START_SECONDS * 1000)]
    if agent_args:
        args += ["--", *agent_args]
    return call(*args)


def start_refusal() -> str | None:
    """Why a start_agent now would be refused, or None: asked ahead of something that must not happen unless the start will
    (Rotation ending the old Session), by the same rule agent.start applies."""
    try:
        return bus.call("agent.may_start").get("refused")
    except (bus.Busy, bus.ServerDown) as e:
        return not_served(e)


def not_served(e: bus.Refused) -> str:
    """Why a start was not served, the same for start_agent and start_refusal: the server down (bus.Client raises ServerDown
    only when server.status() says so), or one on its way up still not serving after the Client's wait; nothing ran either way."""
    if isinstance(e, bus.ServerDown):
        return SERVER_DOWN
    return f"{e}; nothing started, so start it again once the web server serves"


@bus.server_op("agent.may_start", timeout=START_SECONDS + 30)
def _serve_may_start() -> dict:
    from coordinator import limits

    why = limits.refusal()
    return {"refused": why} if why else {}


@bus.server_op("agent.start", timeout=START_SECONDS + 30)
def _serve_start(agent: str, pane: str, kind: str, args: list[str]) -> dict:
    # Runs in the web server: every agent start but the Overwatcher's forced restart comes through here.
    if why := _serve_may_start().get("refused"):
        return {"refused": why}
    try:
        return {"started": _start(agent, pane, kind, args)}
    except HerdrError as e:
        return {"error": str(e)}


def rename_agent(target: str, name: str) -> None:
    call("agent", "rename", target, name)


def prompt(target: str, text: str) -> dict:
    return call("agent", "prompt", target, text)


def read(target: str, lines: int) -> str:
    """The agent's recent output, or its visible screen while Herdr refuses scrollback (a working or blocked agent)."""
    try:
        return run("agent", "read", target, "--source", "recent-unwrapped", "--lines", str(lines))
    except HerdrError as e:
        if NOT_IDLE not in str(e):
            raise
        return visible(target)


def visible(target: str) -> str:
    return run("agent", "read", target, "--source", "visible")


def isolate(pane_id: str, label: str) -> tuple[str, dict]:
    pane = call("pane", "get", pane_id)["pane"]
    tab = call("tab", "get", pane["tab_id"])["tab"]
    origin = {"tab_id": tab["tab_id"], "label": tab.get("label"), "moved": tab["pane_count"] != 1}
    if not origin["moved"]:
        call("tab", "rename", pane["tab_id"], label[:60])
        return pane_id, origin
    moved = call("pane", "move", pane_id, "--new-tab", "--workspace", pane["workspace_id"], "--label", label[:60], "--no-focus")
    return moved["move_result"]["pane"]["pane_id"], origin


def restore(pane_id: str, origin: dict) -> str:
    if origin["moved"]:
        try:
            moved = call("pane", "move", pane_id, "--tab", origin["tab_id"], "--split", "down", "--no-focus")
            return moved["move_result"]["pane"]["pane_id"]
        except HerdrError:
            pass
    if origin.get("label"):
        call("tab", "rename", call("pane", "get", pane_id)["pane"]["tab_id"], origin["label"])
    return pane_id


def label_tab(pane_id: str, label: str) -> bool:
    tab_id = call("pane", "get", pane_id)["pane"]["tab_id"]
    if call("tab", "get", tab_id)["tab"]["pane_count"] != 1:
        return False
    call("tab", "rename", tab_id, label[:60])
    return True


def send_text(pane_id: str, text: str) -> None:
    call("pane", "send-text", pane_id, text)


def send_keys(target: str, keys: list[str]) -> None:
    call("agent", "send-keys", target, *keys)
