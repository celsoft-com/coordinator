import io
import json
from pathlib import Path

import pytest

from coordinator import agents, decisions, effort as effort_mod, system
from coordinator.effort import Effort

PAYLOAD = json.loads((Path(__file__).parent / "data" / "post-ask-user-question.json").read_text())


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


def answered_in_chat(question, answer):
    # The captured payload with only the question and answer swapped, so the shape is the real one.
    event = json.loads(json.dumps(PAYLOAD))
    for part in ("tool_input", "tool_response"):
        event[part]["questions"][0]["question"] = question
        event[part]["answers"] = {question: answer}
    return event


def test_captured_payload_is_an_answered_ask_user_question():
    assert (PAYLOAD["hook_event_name"], PAYLOAD["tool_name"]) == ("PostToolUse", "AskUserQuestion")
    assert PAYLOAD["tool_response"]["answers"] == {"q7 platform repo: push the branch as a PR?": "Push, open PR"}


def test_matching_by_id_or_unique_choices(conv):
    pending = conv.pending
    assert decisions.matching(pending, "q2 · pages · conv-pages: create the tables?", ["Yes", "No"]) == "q2"
    assert decisions.matching(pending, "platform · conv-platform: push?", ["Push and open PR (Recommended)", "Wait"]) == "q1"
    assert decisions.matching(pending, "Ship it?", ["Yes", "No", "Later"]) == "q2"
    conv.add_pending(agent="conv-pages", context="Other?", choices=["Yes", "No"], thread=[])
    assert decisions.matching(conv.pending, "Ship it?", ["Yes", "No"]) is None


def test_post_tool_records_the_chat_answer_and_says_what_to_run(conv, monkeypatch):
    monkeypatch.setattr(agents, "current_dialog", lambda agent: {"kind": "question", "question": "Push the login fix?", "options": [{"n": 1, "label": "Push (Recommended)"}, {"n": 2, "label": "Don't push"}]})
    event = answered_in_chat("q1 PLATFORM repo, cc/platform: push the login fix as a PR?", "Push, open PR")
    context = decisions.post_tool(conv, event)["hookSpecificOutput"]
    assert context["hookEventName"] == "PostToolUse"
    assert 'Sean answered q1 in chat: "Push, open PR"' in context["additionalContext"]
    assert "resolve q1" in context["additionalContext"] and "1. Push (Recommended); 2. Don't push" in context["additionalContext"]
    assert [m["text"] for m in conv.pending["q1"]["thread"]] == ["Push, open PR"] and conv.pending["q2"]["thread"] == []
    assert decisions.post_tool(conv, event) is None

    monkeypatch.setattr(agents, "current_dialog", lambda agent: {"kind": "question", "question": "Create?", "options": [{"n": 1, "label": "Yes (Recommended)"}, {"n": 2, "label": "No"}]})
    assert 'resolve q2 --answer "Yes (Recommended)"' in decisions.post_tool(conv, answered_in_chat("q2 pages: create the tables?", "Yes"))["hookSpecificOutput"]["additionalContext"]
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    conv.add_pending(agent="conv-pages", context="Rename?", choices=["Rename", "Keep"], thread=[])
    assert "it tells conv-pages" in decisions.post_tool(conv, answered_in_chat("q3: rename it?", "Rename"))["hookSpecificOutput"]["additionalContext"]
    assert decisions.post_tool(conv, answered_in_chat("Unrelated question?", "Sure")) is None


def test_stop_blocks_until_every_answered_decision_is_resolved_or_noted(conv, monkeypatch):
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    assert decisions.stop(conv, {}) is None
    decisions.post_tool(conv, answered_in_chat("q1 PLATFORM repo: push it?", "Push, open PR"))
    for active in (False, True):
        result = decisions.stop(conv, {"stop_hook_active": active})
        assert result["decision"] == "block" and 'q1: Sean answered "Push, open PR"' in result["reason"] and "resolve <id>" in result["reason"]
    conv.add_to_thread("q1", "coordinator", "Which branch?")
    assert decisions.stop(conv, {}) is None
    conv.add_to_thread("q1", "sean", "fix-redirect")
    assert decisions.stop(conv, {})["decision"] == "block"
    conv.pop_pending("q1", "pushed")
    assert decisions.stop(conv, {}) is None


def test_decision_ids_never_repeat(conv):
    conv.pop_pending("q1", "done")
    conv.pop_pending("q2", "done")
    assert conv.add_pending(context="Next?", choices=[], thread=[]) == "q3"


def test_hooks_run_only_for_coordinator_sessions(conv, tmp_path, monkeypatch, capsys):
    hooks = tmp_path / "tmp" / "hooks"
    hooks.mkdir(parents=True)
    monkeypatch.setattr(decisions, "ROOT", tmp_path)
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    monkeypatch.setenv("COORD_EFFORT", "conv")
    post = answered_in_chat("q1 PLATFORM repo: push it?", "Push, open PR")
    stop = {**post, "hook_event_name": "Stop"}
    for role, fires in [(None, False), ("dev", False), ("coordinator", True)]:
        if role:
            (hooks / "s1.role").write_text(role + "\n")
        outputs = []
        for event in (post, stop):
            monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(event)))
            decisions.main()
            outputs.append(capsys.readouterr().out)
        if fires:
            assert "additionalContext" in json.loads(outputs[0])["hookSpecificOutput"] and json.loads(outputs[1])["decision"] == "block"
        else:
            assert outputs == ["", ""] and conv.pending["q1"]["thread"] == []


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
