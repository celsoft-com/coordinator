import json
import os
import re
import sys
from pathlib import Path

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


def turn_answers(transcript: Path) -> list[tuple[str, list[str], str]]:
    entries = [json.loads(line) for line in transcript.read_text().splitlines()] if transcript.exists() else []
    prompts = [i for i, e in enumerate(entries) if e.get("type") == "user" and isinstance(e.get("message", {}).get("content"), str)]
    found = []
    for e in entries[prompts[-1] if prompts else 0:]:
        result = e.get("toolUseResult")
        if isinstance(result, dict) and isinstance(result.get("answers"), dict):
            for q in result.get("questions", []):
                if q["question"] in result["answers"]:
                    found.append((q["question"], [o["label"] for o in q.get("options", [])], result["answers"][q["question"]]))
    return found


def record_chat_answers(effort: Effort, transcript: Path) -> list[str]:
    recorded = []
    for question, labels, text in turn_answers(transcript):
        pending = effort.pending
        pid = matching(pending, question, labels)
        if not pid or answered(pending).get(pid) == text:
            continue
        effort.add_to_thread(pid, "sean", text)
        recorded.append(pid)
    return recorded


def stop(effort: Effort, event: dict) -> dict | None:
    record_chat_answers(effort, Path(event.get("transcript_path", "")))
    waiting = answered(effort.pending)
    # One reminder per stop: a second block in a row would trap a coordinator that has a real reason to wait.
    if not waiting or event.get("stop_hook_active"):
        return None
    lines = [f'{pid}: Sean answered "{text}".' for pid, text in waiting.items()]
    return {"decision": "block", "reason": (
        "Before ending the turn, act on Sean's answers: " + " ".join(lines)
        + " For each, tell or choose for the agent, then run `mise run coord -- resolve <id> --answer \"<Sean's answer>\"`;"
        " or `mise run coord -- note <id> \"<message>\"` if you need more from him."
    )}


def main() -> None:
    event = json.load(sys.stdin)
    role = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.role"
    slug = os.environ.get("COORD_EFFORT")
    if not slug or not role.exists() or role.read_text().strip() != "coordinator":
        return
    if result := stop(Effort(slug), event):
        print(json.dumps(result))


if __name__ == "__main__":
    main()
