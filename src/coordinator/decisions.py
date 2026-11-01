import re

from coordinator import agents, bus, herdr
from coordinator.effort import Effort
from coordinator.screen import plain

NOT_ANSWERED = "[User did not answer"


def matching(pending: dict[str, dict], question: str, labels: list[str]) -> str | None:
    named = [pid for pid in re.findall(r"\bq\d+\b", question) if pid in pending]
    if named:
        return named[0]
    # Without the id in the question, the same choices identify the decision, but only when no other open one offers them.
    offered = {plain(label) for label in labels}
    found = [pid for pid, item in pending.items() if item.get("choices") and {plain(c) for c in item["choices"]} <= offered]
    return found[0] if len(found) == 1 else None


def answered(pending: dict[str, dict]) -> dict[str, str]:
    return {pid: item["thread"][-1]["text"] for pid, item in pending.items() if item.get("thread") and item["thread"][-1]["from"] == "sean"}


def _decision(effort: Effort, q: dict) -> str | None:
    return matching(effort.pending, q["question"], [o["label"] for o in q.get("options", [])])


def read_chat_answers(effort: Effort, event: dict) -> tuple[list[str], list[str]]:
    response = event.get("tool_response")
    # A denied question comes back as an error string, not answers; like the message-instead placeholder, it means Sean wants to talk first.
    if not isinstance(response, dict):
        return [], [pid for q in (event.get("tool_input") or {}).get("questions", []) if (pid := _decision(effort, q))]
    recorded, discuss = [], []
    for q in response.get("questions", []):
        text = response.get("answers", {}).get(q["question"])
        pid = text and _decision(effort, q)
        if not pid:
            continue
        if text.startswith(NOT_ANSWERED):
            discuss.append(pid)
        elif answered(effort.pending).get(pid) != text:
            effort.add_to_thread(pid, "sean", text)
            recorded.append(pid)
    return recorded, discuss


def next_step(effort: Effort, pid: str, text: str) -> str:
    agent = effort.pending[pid].get("agent")
    if not agent:
        return f'Sean answered {pid} in chat: "{text}". Act on it now, in this turn, then call `mcp__bus__resolve` with id {pid} and answer "<the outcome>".'
    try:
        d = agents.current_dialog(agent)
    except (agents.AgentError, herdr.HerdrError):
        d = None
    run = f'Sean answered {pid} in chat: "{text}". Run now, in this turn, before anything else: '
    if not d or d["kind"] != "question":
        return run + f'`mcp__bus__resolve` with id {pid} and answer "<Sean\'s answer, worded for {agent}>"; it tells {agent}.'
    match = next((o["label"] for o in d["options"] if plain(o["label"]) == plain(text)), None)
    if match:
        return run + f'`mcp__bus__resolve` with id {pid} and answer "{match}"; it picks that option in {agent}\'s question.'
    options = "; ".join(f'{o["n"]}. {o["label"]}' for o in d["options"])
    return run + f'`mcp__bus__resolve` with id {pid} and answer "<the option that means Sean\'s answer>"; {agent} is asking "{d["question"]}" with options {options}.'


def post_tool(effort: Effort, event: dict) -> dict | None:
    recorded, discuss = read_chat_answers(effort, event)
    lines = [next_step(effort, pid, effort.pending[pid]["thread"][-1]["text"]) for pid in recorded]
    lines += [f"Sean wants to discuss {pid} first: read his message and respond to it. Do not resolve {pid}; it stays open until the discussion settles." for pid in discuss]
    if not lines:
        return None
    return {"hookSpecificOutput": {"hookEventName": event.get("hook_event_name", "PostToolUse"), "additionalContext": " ".join(lines)}}


def chat_background(q: dict) -> str:
    """A chat question's background, from what the Coordinator wrote into it: its header and what each option does."""
    lines = [f"Asked in chat{': ' + q['header'] if q.get('header') else ''}."]
    lines += [f"{o.get('label', '')}: {o['description']}" for o in q.get("options", []) if o.get("description")]
    return "\n".join(lines)


def pre_tool(effort: Effort, event: dict) -> dict | None:
    """Every question a Coordinator asks Sean in chat becomes a Decision, so it shows in Your next step and can be answered from the page."""
    tool_input = dict(event.get("tool_input") or {})
    questions, changed = [], False
    for q in tool_input.get("questions", []):
        labels = [o.get("label", "") for o in q.get("options", [])]
        if re.search(r"\bq\d+\b", q.get("question", "")) and not matching(effort.pending, q.get("question", ""), []):
            # It names a Decision by id already (the usual way); leave the question as the Coordinator wrote it.
            questions.append(q)
            continue
        pid = matching(effort.pending, q.get("question", ""), labels)
        if pid:
            item = effort.pending[pid]
            if item.get("asked_in_chat") and (item.get("context") != q["question"] or item.get("choices") != labels):
                bus.merge([*effort.key, "pending", pid], {"context": q["question"], "choices": labels})
        else:
            try:
                pid = effort.add_pending(about=" ".join(q.get("question", "").split())[:80], context=q.get("question", ""), choices=labels, thread=[], asked_in_chat=True,
                                         background=chat_background(q))
            except SystemExit as refused:
                return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": str(refused)}}
        if not re.search(rf"\b{pid}\b", q.get("question", "")):
            # The id goes into the question itself, so the answer that comes back is matched to this Decision.
            q, changed = {**q, "question": f"{pid} · {q['question']}"}, True
        questions.append(q)
    if not changed:
        return None
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": {**tool_input, "questions": questions}}}


def unresolved(effort: Effort) -> str | None:
    waiting = answered(effort.pending)
    if not waiting:
        return None
    lines = [f'{pid}: Sean answered "{text}".' for pid, text in waiting.items()]
    return (
        "Act on Sean's answers: " + " ".join(lines)
        + " For each, call `mcp__bus__resolve` with its id and the answer for the agent, which delivers it to the agent;"
        " or `mcp__bus__note` with its id and your message if you need more from Sean first."
    )


def superseded(pending: dict[str, dict]) -> set[str]:
    """A Decision is superseded when a newer open one in the same Effort, from the same asker, is about the same thing."""
    newest = {}
    for pid in sorted(pending, key=lambda p: int(p[1:])):
        item = pending[pid]
        if item.get("about"):
            newest[(item.get("agent"), " ".join(item["about"].lower().split()))] = pid
    return {pid for pid, item in pending.items() if item.get("about") and newest[(item.get("agent"), " ".join(item["about"].lower().split()))] != pid}


def next_steps(efforts: list[dict]) -> list[tuple[dict, str, dict]]:
    """What truly needs Sean's answer, oldest first: open, not answered, not superseded, and not on a stopped Effort."""
    found = [
        (e, pid, item)
        for e in efforts if not e.get("stopped")
        for pid, item in e["pending"].items()
        if pid not in answered(e["pending"]) and pid not in superseded(e["pending"])
    ]
    return sorted(found, key=lambda f: (f[2].get("at", ""), int(f[1][1:])))


def question(item: dict) -> str:
    return item.get("question") or item.get("context") or f"{item.get('agent')} asks: {item.get('request')}"


def background(item: dict) -> str:
    # Every Decision posted now carries its own background (decision.add refuses one without); older ones get one built from what they carry.
    if item.get("background"):
        return item["background"]
    if item.get("request"):
        return f"Draft reply: {item.get('draft')}\nWhy it came to you: {item.get('reason', '')}"
    asker = " in ".join(filter(None, [item.get("agent"), item.get("repo")]))
    return "\n".join(filter(None, [asker and f"Asked by {asker}.", item.get("change") and f"The change: {item['change']}"]))
