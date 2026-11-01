import json
import os
import subprocess
import sys
import time
import tomllib

from coordinator import bus, herdr
from coordinator.effort import ROOT, agent_name, now

TABLE = ROOT / "agents.toml"
CHECK_ON = ("startup", "resume")


def table() -> dict[str, dict]:
    return tomllib.loads(TABLE.read_text())


def role_of(member: dict) -> str:
    role = member.get("role") or "dev"
    return {"dev": "repo", "maintainer": "maintainer", "maintenance": "maintenance", "quality": "quality", "harness": "harness", "architect": "architect"}.get(role, "review")


def model_for(role: str) -> str:
    # Sean's choice for a role, kept on the bus, wins over the Agent Table's.
    return (bus.read(["models", role]) or {}).get("model") or table()[role]["model"]


def expected(role: str, slug: str | None = None, remote_control: bool = True) -> dict:
    """What a Session of this role must run with; remote_control False keeps Remote Control off whatever the Agent Table says,
    as for an Architect Queue run, which is never opened to Sean."""
    row = table()[role]
    name = agent_name(row["name"].format(slug=slug or "")) if row["remote_control"] and remote_control else None
    return {"role": role, "model": model_for(role), "remote_control": name}


MODELS = ("opus", "sonnet", "haiku", "fable")


@bus.op("model.set")
def _model_set(state, caller, role, model):
    """Sean sets the model for one role; every launch and Launch Check of that role uses it from here on."""
    if caller and caller["role"] != "overwatch":
        raise bus.Refused("only Sean (the Web Page) or the Overwatcher changes a role's model")
    if role not in table():
        raise bus.Refused(f"no role {role} in the Agent Table")
    if model not in MODELS:
        raise bus.Refused(f"model must be one of {', '.join(MODELS)}")
    state.setdefault("models", {})[role] = {"model": model, "at": now(), "by": (caller or {}).get("id") or "sean"}
    running = [a for a in state.get("agents", {}).values() if a["role"] == role and a.get("lifecycle") in ("starting", "running") and a.get("pane")]
    return {"role": role, "model": model, "panes": [a["pane"] for a in running]}


def set_model(role: str, model: str) -> dict:
    """Change a role's model, and switch its running agents with /model once each is at its prompt (Session control)."""
    from coordinator import outbox
    result = bus.call("model.set", role=role, model=model)
    for pane in result["panes"]:
        outbox.queue(pane, f"/model {model}")
    return result


@bus.op("launch.facts")
def _facts(state, caller, session, facts):
    # Each Session's model and Remote Control as its Launch Check found them, on its agent's record.
    for agent in state.get("agents", {}).values():
        if agent.get("session") == session:
            agent["launch"] = facts
            return {"id": agent["id"]}
    state.setdefault("launch", {})[session] = facts
    return {"id": None}


@bus.op("launch.state", writes=False)
def _launch_state(state, caller, session):
    for agent in state.get("agents", {}).values():
        if agent.get("session") == session and agent.get("launch"):
            return agent["launch"]
    return state.get("launch", {}).get(session) or {}


# Roles whose every start is a new Session: never resumed, never rotated (the Architect's only memory is the Design Document).
FRESH_ONLY = frozenset({"architect"})


def claude_args(role: str, slug: str | None = None, resume: str | None = None, remote_control: bool = True) -> list[str]:
    if resume and role in FRESH_ONLY:
        raise ValueError(f"a {role} Session is never resumed; start a fresh one")
    want = expected(role, slug, remote_control)
    rc = ["--remote-control", want["remote_control"], "-n", want["remote_control"]] if want["remote_control"] else []
    return ["--model", want["model"], *rc, *(["--resume", resume] if resume else [])]


def without_overrides(args: list[str]) -> list[str]:
    # Saved per-Effort agent_args may carry flags the table owns; the table wins.
    owned, kept, skip = {"--model", "--remote-control", "-n", "--name"}, [], False
    for a in args:
        if skip:
            skip = False
        elif a in owned:
            skip = True
        elif not any(a.startswith(o + "=") for o in owned):
            kept.append(a)
    return kept


def flag(argv: list[str], name: str) -> str | None:
    for i, a in enumerate(argv):
        if a == name and i + 1 < len(argv):
            return argv[i + 1]
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return None


def model_matches(want: str, actual: str) -> bool:
    return actual == want or want in actual.split("-")


def plan_check(want: dict, argv: list[str], reported_model: str | None) -> dict:
    """What a starting Session must do so its model and Remote Control match the table: nothing, type commands, or exit."""
    # An explicit --model that disagrees is a launch bug, so the Session exits; no flag means the default model,
    # as after Herdr restores a pane or Sean types `claude`, so the right one is set with /model.
    chosen = flag(argv, "--model")
    actual_model = chosen or reported_model
    actual_rc = flag(argv, "--remote-control")
    problems, typed = [], []
    if chosen and not model_matches(want["model"], chosen):
        problems.append(f"launched with --model {chosen}, the table says {want['model']}")
    elif not chosen and not (reported_model and model_matches(want["model"], reported_model)):
        typed.append(f"/model {want['model']}")
    if actual_rc and actual_rc != want["remote_control"]:
        problems.append(f"Remote Control is on as {actual_rc}, the table says " + (want["remote_control"] or "off"))
    elif not actual_rc and want["remote_control"]:
        typed.append(f"/remote-control {want['remote_control']}")
    return {"ok": not problems, "problems": problems, "typed": [] if problems else typed, "exit": bool(problems),
            "model": want["model"] if not problems else actual_model, "remote_control": want["remote_control"] if not problems else actual_rc}


def claude_argv(pane: str) -> list[str]:
    info = herdr.call("pane", "process-info", "--pane", pane)["process_info"]
    procs = [p for p in info.get("foreground_processes", []) if (p.get("argv") or [""])[0].rsplit("/", 1)[-1] == "claude"]
    return procs[0]["argv"] if procs else []


def record(session: str, result: dict) -> None:
    facts = {k: result.get(k) for k in ("at", "model", "remote_control", "problems", "typed", "expected")}
    bus.call("launch.facts", session=session, facts=facts)


def state(session: str | None) -> dict:
    data = bus.call("launch.state", session=session) if session else {}
    if not data:
        return {}
    return {"model": data.get("model"), "remote_control": data.get("remote_control") or "off", **({"launch_problems": data["problems"]} if data.get("problems") else {})}


def wait_for_prompt(pane: str, seconds: int = 90) -> bool:
    for _ in range(seconds):
        try:
            if herdr.call("agent", "get", pane)["agent"]["agent_status"] in ("idle", "done"):
                return True
        except herdr.HerdrError:
            pass
        time.sleep(1)
    return False


def check(role: str, slug: str | None, session: str, pane: str, reported_model: str | None, remote_control: bool = True) -> dict:
    want = expected(role, slug, remote_control)
    argv = claude_argv(pane) if pane else []
    result = {"at": now(), "session": session, "pane": pane, "expected": want, "argv": argv, **plan_check(want, argv, reported_model)}
    record(session, result)
    commands = ["/exit"] if result["exit"] else result["typed"]
    if pane and commands and wait_for_prompt(pane):
        for text in commands:
            herdr.call("agent", "prompt", pane, text)
            time.sleep(2)
    return result


def hook(role: str, slug: str | None, remote_control: bool = True) -> None:
    # SessionStart must return at once, so the check waits for the prompt in a detached child.
    event = json.load(sys.stdin)
    if event.get("source", "startup") not in CHECK_ON:
        return
    model = event.get("model")
    model = model.get("id") if isinstance(model, dict) else model
    cmd = [sys.executable, "-m", "coordinator.launch", "check", role, slug or "", event.get("session_id", "none"), os.environ.get("HERDR_PANE_ID", ""), model or "",
           *([] if remote_control else [OFF])]
    subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


# The last argument of the hook and check commands when Remote Control stays off whatever the Agent Table says.
OFF = "remote-control-off"


def hook_entry(role: str, slug: str | None, remote_control: bool = True) -> dict:
    command = f"{json.dumps(str(ROOT / '.venv' / 'bin' / 'python'))} -m coordinator.launch hook {role} {json.dumps(slug or '')}"
    command += "" if remote_control else f" {OFF}"
    return {"matcher": "startup|resume", "hooks": [{"type": "command", "command": command}]}


def main() -> None:
    mode, role, slug = sys.argv[1], sys.argv[2], sys.argv[3] or None
    remote_control = sys.argv[-1] != OFF
    if mode == "hook":
        hook(role, slug, remote_control)
    else:
        session, pane, model = sys.argv[4:7]
        check(role, slug, session, pane, model or None, remote_control)


if __name__ == "__main__":
    main()
