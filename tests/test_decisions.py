import io
import json

import pytest

from coordinator import agents, decisions, effort as effort_mod, system
from coordinator.effort import Effort


@pytest.fixture
def conv(tmp_path, monkeypatch):
    (tmp_path / "archetypes" / "default").mkdir(parents=True)
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", tmp_path / "archetypes")
    effort = Effort.create("conv", "default")
    effort.update_settings(coordinator_pane="w2:p1")
    effort.add_pending(agent="conv-platform", repo="platform", about="login fix", context="Push it?", choices=["Push and open PR", "Wait"], thread=[])
    effort.add_pending(agent="conv-pages", repo="pages", about="tables", context="Create them?", choices=["Yes", "No"], thread=[])
    return effort


def asked(question, labels, answer):
    result = {"questions": [{"question": question, "options": [{"label": label} for label in labels]}], "answers": {question: answer}}
    return {"type": "user", "message": {"content": [{"type": "tool_result", "content": "answered"}]}, "toolUseResult": result}


def transcript(tmp_path, *entries):
    path = tmp_path / "session.jsonl"
    path.write_text("".join(json.dumps(e) + "\n" for e in entries))
    return path


def prompt(text):
    return {"type": "user", "message": {"content": text}}


def test_matching_by_id_or_unique_choices(conv):
    pending = conv.pending
    assert decisions.matching(pending, "q2 · pages · conv-pages: create the tables?", ["Yes", "No"]) == "q2"
    assert decisions.matching(pending, "platform · conv-platform: push?", ["Push and open PR (Recommended)", "Wait"]) == "q1"
    assert decisions.matching(pending, "Ship it?", ["Yes", "No", "Later"]) == "q2"
    conv.add_pending(agent="conv-pages", context="Other?", choices=["Yes", "No"], thread=[])
    assert decisions.matching(conv.pending, "Ship it?", ["Yes", "No"]) is None


def test_stop_records_a_chat_answer_and_blocks_until_resolved(conv, tmp_path):
    path = transcript(tmp_path,
                      prompt("earlier"), asked("Old question?", ["Yes", "No"], "No"),
                      prompt("WEB>COORD: something"), {"type": "assistant", "message": {"content": [{"type": "text", "text": "asking"}]}},
                      asked("platform · conv-platform: push the login fix?", ["Push and open PR (Recommended)", "Wait"], "Push and open PR (Recommended)"))
    result = decisions.stop(conv, {"transcript_path": str(path)})
    assert result["decision"] == "block" and 'q1: Sean answered "Push and open PR (Recommended)"' in result["reason"]
    assert "resolve <id>" in result["reason"]
    assert conv.pending["q1"]["thread"] == [{"at": conv.pending["q1"]["thread"][0]["at"], "from": "sean", "text": "Push and open PR (Recommended)"}]
    assert conv.pending["q2"]["thread"] == []

    assert decisions.stop(conv, {"transcript_path": str(path), "stop_hook_active": True}) is None
    assert len(conv.pending["q1"]["thread"]) == 1
    conv.add_to_thread("q1", "coordinator", "Which branch?")
    assert decisions.stop(conv, {"transcript_path": str(transcript(tmp_path, prompt("next")))}) is None
    conv.add_to_thread("q1", "sean", "fix-redirect")
    conv.pop_pending("q1", "pushed")
    assert decisions.stop(conv, {"transcript_path": str(path)}) is None


def test_hook_runs_only_for_coordinator_sessions(conv, tmp_path, monkeypatch, capsys):
    hooks = tmp_path / "tmp" / "hooks"
    hooks.mkdir(parents=True)
    monkeypatch.setattr(decisions, "ROOT", tmp_path)
    monkeypatch.setenv("COORD_EFFORT", "conv")
    conv.add_to_thread("q1", "sean", "Wait")
    event = json.dumps({"session_id": "s1", "transcript_path": str(tmp_path / "none.jsonl")})
    for role, blocks in [(None, False), ("dev", False), ("coordinator", True)]:
        if role:
            (hooks / "s1.role").write_text(role + "\n")
        monkeypatch.setattr("sys.stdin", io.StringIO(event))
        decisions.main()
        printed = capsys.readouterr().out
        assert (json.loads(printed)["decision"] == "block") if blocks else printed == ""


def test_web_answer_answers_the_coordinators_matching_dialog(conv, monkeypatch):
    dialog = {"kind": "question", "question": "platform · conv-platform: push the login fix?", "options": [{"n": 1, "label": "Push and open PR (Recommended)"}, {"n": 2, "label": "Wait"}]}
    chosen, typed = [], []
    monkeypatch.setattr(agents, "current_dialog", lambda pane: dialog)
    monkeypatch.setattr(agents, "choose", lambda pane, text: chosen.append((pane, text)) or {"chose": text, "after": {"status": "working"}})
    monkeypatch.setattr(system, "to_coordinator", lambda slug, text: typed.append(text) or {"told": text})
    result = system.answer_decision("conv", "q1", "Push and open PR")
    assert chosen == [("w2:p1", "Push and open PR")] and typed == [] and system.received(result) == "yes"

    assert system.received(system.answer_decision("conv", "q2", "Yes")) == "yes"
    assert typed[0].startswith("WEB>COORD: q2: Yes") and len(chosen) == 1

    assert system.received({"chose": "x", "after": {"status": "blocked", "stuck": True}}) == "stuck"
    assert system.received({"queued": "x", "pending": 1}) == "queued"
    assert system.received("never launched") == "never launched"
