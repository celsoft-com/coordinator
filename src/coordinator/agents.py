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
        options = [f"{o['n']}. {o['label']}" for o in d["options"]]
        if d["kind"] == "question":
            return {"agent": target, "need": "question", **said, **part(d), "question": d["question"], "options": options}
        if d["kind"] == "review":
            return {"agent": target, "need": "review", **part(d), "answers": [f"{a['question']} → {a['answer']}" for a in d["answers"]], "options": options}
        return {"agent": target, "need": d["kind"], **said, "title": d["title"], "detail": d.get("detail", [])}
    text = herdr.visible(target) if state in ("blocked", "working") else herdr.read(target, 200)
    return {"agent": target, "status": state, "said": llm.condense(screen.last_message(text, 20000), limit)}


def part(d: dict) -> dict:
    if not d.get("questions"):
        return {}
    n = len(d["questions"])
    step = f"{d['questions'].index(d['current']) + 1} of {n}" if d.get("current") else f"all {n} answered"
    return {"part": step, "questions": d["questions"]}


def settle(target: str, before: dict | None, seconds: float = 10, seq: int | None = None) -> dict:
    # Herdr can report blocked for a moment after a dialog closes, so wait for a real change before judging.
    for _ in range(int(seconds * 2)):
        time.sleep(0.5)
        agent = herdr.call("agent", "get", target)["agent"]
        if agent["agent_status"] != "blocked":
            if seq is None or agent.get("state_change_seq") != seq:
                return {"status": agent["agent_status"]}
            continue
        now = screen.dialog(herdr.visible(target))
        if now and not screen.same(now, before):
            return {"status": "blocked", "next": brief(target, context=False)}
    return {"status": status(target), "stuck": True, "screen": brief(target, context=False)}


def _press(target: str, d: dict, option: dict) -> dict:
    herdr.send_keys(target, screen.keys_to(d, option))
    return settle(target, d)


def approve(target: str) -> dict:
    d = current_dialog(target)
    if not d or d["kind"] not in ("permission", "trust"):
        raise AgentError(f"{target} is not showing a permission or trust dialog")
    after = _press(target, d, screen.approve_target(d))
    return {"approved": d["title"], "detail": d.get("detail", []), "after": after}


def choose(target: str, option: str) -> dict:
    d = current_dialog(target)
    if not d or d["kind"] not in ("question", "review"):
        raise AgentError(f"{target} is not showing a question")
    match = next((o for o in d["options"] if str(o["n"]) == option or o["label"].lower() == option.lower()), None)
    if match:
        return {"chose": match["label"], "after": _press(target, d, match)}
    if d["kind"] == "review":
        raise AgentError(f"{target} is on the review screen; choose 'Submit answers' or 'Cancel'")
    free = next((o for o in d["options"] if o["label"].startswith("Type something")), None)
    if not free:
        raise AgentError(f"{target}: no option {option!r} and no free-text option")
    herdr.send_keys(target, screen.keys_to(d, free)[:-1])
    herdr.send_text(herdr.call("agent", "get", target)["agent"]["pane_id"], option)
    # An Enter sent before the dialog shows the typed text is swallowed, so press it once the text is in, and again if it was lost.
    for attempt in range(40):
        time.sleep(0.5)
        now = current_dialog(target)
        if not screen.same(now, d):
            return {"typed": option, "after": settle(target, d)}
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
        raise AgentError(f"{target} is blocked on a {d['kind']} dialog; answer it with approve or choose first")
    seq = herdr.call("agent", "get", target)["agent"].get("state_change_seq")
    result = send(target, text)
    return {**result, "after": settle(target, None, seq=seq)} if "told" in result else result
