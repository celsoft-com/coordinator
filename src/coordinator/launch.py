import json
import os
import subprocess
import sys
import time
import tomllib

from coordinator import herdr
from coordinator.effort import ROOT, agent_name, now

TABLE = ROOT / "agents.toml"
HOOKS = ROOT / "tmp" / "hooks"
CHECK_ON = ("startup", "resume")


def table() -> dict[str, dict]:
    return tomllib.loads(TABLE.read_text())


def role_of(member: dict) -> str:
    role = member.get("role") or "dev"
    return {"dev": "repo", "maintainer": "maintainer", "maintenance": "maintenance", "quality": "quality", "harness": "harness"}.get(role, "review")


def expected(role: str, slug: str | None = None) -> dict:
    row = table()[role]
    name = agent_name(row["name"].format(slug=slug or "")) if row["remote_control"] else None
    return {"role": role, "model": row["model"], "remote_control": name}


def claude_args(role: str, slug: str | None = None, resume: str | None = None) -> list[str]:
    want = expected(role, slug)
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
    HOOKS.mkdir(parents=True, exist_ok=True)
    (HOOKS / f"{session}.launch.json").write_text(json.dumps(result, indent=2) + "\n")
    with (HOOKS / "launch.log").open("a") as f:
        f.write(json.dumps({k: v for k, v in result.items() if k != "argv"}) + "\n")


def state(session: str | None) -> dict:
    path = HOOKS / f"{session}.launch.json" if session else None
    if not path or not path.exists():
        return {}
    data = json.loads(path.read_text())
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


def check(role: str, slug: str | None, session: str, pane: str, reported_model: str | None) -> dict:
    want = expected(role, slug)
    argv = claude_argv(pane) if pane else []
    result = {"at": now(), "session": session, "pane": pane, "expected": want, "argv": argv, **plan_check(want, argv, reported_model)}
    record(session, result)
    commands = ["/exit"] if result["exit"] else result["typed"]
    if pane and commands and wait_for_prompt(pane):
        for text in commands:
            herdr.call("agent", "prompt", pane, text)
            time.sleep(2)
    return result


def hook(role: str, slug: str | None) -> None:
    # SessionStart must return at once, so the check waits for the prompt in a detached child.
    event = json.load(sys.stdin)
    if event.get("source", "startup") not in CHECK_ON:
        return
    model = event.get("model")
    model = model.get("id") if isinstance(model, dict) else model
    cmd = [sys.executable, "-m", "coordinator.launch", "check", role, slug or "", event.get("session_id", "none"), os.environ.get("HERDR_PANE_ID", ""), model or ""]
    subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def hook_entry(role: str, slug: str | None) -> dict:
    command = f"{json.dumps(str(ROOT / '.venv' / 'bin' / 'python'))} -m coordinator.launch hook {role} {json.dumps(slug or '')}"
    return {"matcher": "startup|resume", "hooks": [{"type": "command", "command": command}]}


def main() -> None:
    mode, role, slug = sys.argv[1], sys.argv[2], sys.argv[3] or None
    if mode == "hook":
        hook(role, slug)
    else:
        session, pane, model = sys.argv[4:7]
        check(role, slug, session, pane, model or None)


if __name__ == "__main__":
    main()
