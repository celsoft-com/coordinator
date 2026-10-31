import json
import os
import re
import sys

from coordinator import agents, herdr
from coordinator.effort import ROOT, Effort
from coordinator.screen import plain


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


def record_chat_answers(effort: Effort, response: dict) -> list[str]:
    recorded = []
    for q in response.get("questions", []):
        text = response.get("answers", {}).get(q["question"])
        pid = text and matching(effort.pending, q["question"], [o["label"] for o in q.get("options", [])])
        if pid and answered(effort.pending).get(pid) != text:
            effort.add_to_thread(pid, "sean", text)
            recorded.append(pid)
    return recorded


def next_step(effort: Effort, pid: str, text: str) -> str:
    agent = effort.pending[pid].get("agent")
    if not agent:
        return f'Sean answered {pid} in chat: "{text}". Act on it now, in this turn, then run `mise run coord -- resolve {pid} --answer "<the outcome>"`.'
    try:
        d = agents.current_dialog(agent)
    except (agents.AgentError, herdr.HerdrError):
        d = None
    run = f'Sean answered {pid} in chat: "{text}". Run now, in this turn, before anything else: '
    if not d or d["kind"] != "question":
        return run + f'`mise run coord -- resolve {pid} --answer "<Sean\'s answer, worded for {agent}>"`; it tells {agent}.'
    match = next((o["label"] for o in d["options"] if plain(o["label"]) == plain(text)), None)
    if match:
        return run + f'`mise run coord -- resolve {pid} --answer "{match}"`; it picks that option in {agent}\'s question.'
    options = "; ".join(f'{o["n"]}. {o["label"]}' for o in d["options"])
    return run + f'`mise run coord -- resolve {pid} --answer "<the option that means Sean\'s answer>"`; {agent} is asking "{d["question"]}" with options {options}.'


def post_tool(effort: Effort, event: dict) -> dict | None:
    recorded = record_chat_answers(effort, event.get("tool_response") or {})
    if not recorded:
        return None
    text = " ".join(next_step(effort, pid, effort.pending[pid]["thread"][-1]["text"]) for pid in recorded)
    return {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": text}}


def stop(effort: Effort, event: dict) -> dict | None:
    waiting = answered(effort.pending)
    if not waiting:
        return None
    lines = [f'{pid}: Sean answered "{text}".' for pid, text in waiting.items()]
    return {"decision": "block", "reason": (
        "Before ending the turn, act on Sean's answers: " + " ".join(lines)
        + " For each, run `mise run coord -- resolve <id> --answer \"<answer for the agent>\"`, which delivers it to the agent;"
        " or `mise run coord -- note <id> \"<message>\"` if you need more from Sean first."
    )}


def main() -> None:
    event = json.load(sys.stdin)
    role = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.role"
    slug = os.environ.get("COORD_EFFORT")
    if not slug or not role.exists() or role.read_text().strip() != "coordinator":
        return
    hook = post_tool if event.get("hook_event_name") == "PostToolUse" else stop
    if result := hook(Effort(slug), event):
        print(json.dumps(result))


if __name__ == "__main__":
    main()
