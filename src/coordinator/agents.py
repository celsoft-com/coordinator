import fcntl
import json
import re
import time
from contextlib import contextmanager
from pathlib import Path

from coordinator import herdr, llm, screen
from coordinator.effort import ROOT, now

PROJECTS = Path.home() / ".claude" / "projects"
OUTBOX = ROOT / "tmp" / "outbox.json"
HOLD_SECONDS = 10

SAID_LIMIT = 800

CHECKIN = (
    "Status check. Reply in at most 6 short bullets and nothing else: "
    "what you are working on, where it stands, your next step, anything blocking you, "
    "and any decision you need from me. If you are mid-task, finish the current step first."
)


class AgentError(RuntimeError):
    pass


def status(target: str) -> str:
    return herdr.call("agent", "get", target)["agent"]["agent_status"]


def current_dialog(target: str) -> dict | None:
    return screen.dialog(herdr.visible(target)) if status(target) == "blocked" else None


def transcript_said(cwd: str, session: str) -> str | None:
    path = PROJECTS / re.sub(r"[^A-Za-z0-9]", "-", cwd) / f"{session}.jsonl"
    if not path.exists():
        return None
    texts: list[str] = []
    for line in path.read_text().splitlines():
        entry = json.loads(line)
        content = entry.get("message", {}).get("content")
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content or []
        said = [b["text"] for b in blocks if isinstance(b, dict) and b.get("type") == "text"]
        if entry.get("type") == "user" and said:
            texts = []
        elif entry.get("type") == "assistant":
            texts += said
    return "\n".join(texts) or None


def said_above(target: str, text: str, limit: int) -> str:
    said, complete = screen.above_dialog(text)
    if not complete:
        agent = herdr.call("agent", "get", target)["agent"]
        session = agent.get("agent_session", {}).get("value")
        said = (session and transcript_said(agent["cwd"], session)) or said
    return llm.condense(said, limit) if said else ""


def brief(target: str, limit: int = SAID_LIMIT, context: bool = True) -> dict:
    state = status(target)
    if state == "blocked" and (d := screen.dialog(text := herdr.visible(target))):
        said = {"said": s} if context and (s := said_above(target, text, limit)) else {}
        if d["kind"] == "question":
            return {"agent": target, "need": "question", **said, "question": d["question"], "options": [f"{o['n']}. {o['label']}" for o in d["options"]]}
        return {"agent": target, "need": d["kind"], **said, "title": d["title"], "detail": d.get("detail", [])}
    text = herdr.visible(target) if state in ("blocked", "working") else herdr.read(target, 200)
    return {"agent": target, "status": state, "said": llm.condense(screen.last_message(text, 20000), limit)}


def _press(target: str, d: dict, option: dict) -> None:
    herdr.send_keys(target, screen.keys_to(d, option))
    for _ in range(20):
        time.sleep(0.5)
        if current_dialog(target) != d:
            return
    raise AgentError(f"{target} still shows the same dialog after selecting {option['label']!r}")


def approve(target: str) -> dict:
    d = current_dialog(target)
    if not d or d["kind"] not in ("permission", "trust"):
        raise AgentError(f"{target} is not showing a permission or trust dialog")
    _press(target, d, screen.approve_target(d))
    return {"approved": d["title"], "detail": d.get("detail", [])}


def choose(target: str, option: str) -> dict:
    d = current_dialog(target)
    if not d or d["kind"] != "question":
        raise AgentError(f"{target} is not showing a question")
    match = next((o for o in d["options"] if str(o["n"]) == option or o["label"].lower() == option.lower()), None)
    if match:
        _press(target, d, match)
        return {"chose": match["label"]}
    free = next((o for o in d["options"] if o["label"].startswith("Type something")), None)
    if not free:
        raise AgentError(f"{target}: no option {option!r} and no free-text option")
    herdr.send_keys(target, screen.keys_to(d, free)[:-1])
    herdr.send_text(herdr.call("agent", "get", target)["agent"]["pane_id"], option)
    # An Enter sent before the dialog shows the typed text is swallowed, so press it once the text is in, and again if it was lost.
    for attempt in range(40):
        time.sleep(0.5)
        now = current_dialog(target)
        if not now or now.get("question") != d["question"]:
            return {"typed": option}
        if attempt % 4 == 0 and screen.typed(now, option):
            herdr.send_keys(target, ["enter"])
    raise AgentError(f"{target} still shows the question after typing {option!r}")


def checkin(target: str, timeout_ms: int = 300000) -> dict:
    if status(target) == "blocked":
        return brief(target)
    herdr.call("agent", "prompt", target, CHECKIN, "--wait", "--timeout", str(timeout_ms))
    return brief(target)


@contextmanager
def outbox():
    OUTBOX.parent.mkdir(parents=True, exist_ok=True)
    with OUTBOX.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        box = json.loads(OUTBOX.read_text()) if OUTBOX.exists() else {}
        yield box
        OUTBOX.write_text(json.dumps({k: v for k, v in box.items() if v}, indent=2))


def at_prompt(pane: str) -> bool:
    return status(pane) != "blocked" and screen.dialog(herdr.visible(pane)) is None


def flush(pane: str) -> list[str]:
    sent = []
    with outbox() as box:
        queue = box.get(pane, [])
        # Typed text lands in whatever dialog is open, so look at the screen right before every message.
        while queue and at_prompt(pane):
            herdr.prompt(pane, queue[0]["text"])
            sent.append(queue.pop(0)["text"])
    return sent


def flush_all() -> dict[str, list[str]]:
    with outbox() as box:
        panes = list(box)
    sent = {}
    for pane in panes:
        try:
            if delivered := flush(pane):
                sent[pane] = delivered
        except herdr.HerdrError:
            continue
    return sent


def send(target: str, text: str, hold: float = HOLD_SECONDS) -> dict:
    pane = herdr.call("agent", "get", target)["agent"]["pane_id"]
    with outbox() as box:
        box.setdefault(pane, []).append({"at": now(), "text": text})
    deadline = time.time() + hold
    while True:
        flush(pane)
        with outbox() as box:
            waiting = len(box.get(pane, []))
        if not waiting:
            return {"told": text}
        if time.time() >= deadline:
            return {"queued": text, "pending": waiting, "reason": f"{target} is showing a dialog; the watchers deliver it once it is back at its prompt"}
        time.sleep(1)


def deliver(target: str, text: str) -> dict:
    d = current_dialog(target)
    if d and d["kind"] == "question":
        return choose(target, text)
    if d:
        raise AgentError(f"{target} is blocked on a {d['kind']} dialog; approve it first")
    return send(target, text)
