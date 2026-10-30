import json
import re
import time
from pathlib import Path

from coordinator import herdr, llm, screen

PROJECTS = Path.home() / ".claude" / "projects"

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


def deliver(target: str, text: str) -> dict:
    d = current_dialog(target)
    if d and d["kind"] == "question":
        return choose(target, text)
    if d:
        raise AgentError(f"{target} is blocked on a {d['kind']} dialog; approve it first")
    herdr.prompt(target, text)
    return {"told": text}
