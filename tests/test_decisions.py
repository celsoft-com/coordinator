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
    effort.add_pending(agent="conv-platform", repo="platform", about="login fix", context="Push it?", choices=["Push and open PR", "Wait"], thread=[], background="b")
    effort.add_pending(agent="conv-pages", repo="pages", about="tables", context="Create them?", choices=["Yes", "No"], thread=[], background="b")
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
    conv.add_pending(agent="conv-pages", context="Other?", choices=["Yes", "No"], thread=[], background="b")
    assert decisions.matching(conv.pending, "Ship it?", ["Yes", "No"]) is None


def test_post_tool_records_the_chat_answer_and_says_what_to_run(conv, monkeypatch):
    monkeypatch.setattr(agents, "current_dialog", lambda agent: {"kind": "question", "question": "Push the login fix?", "options": [{"n": 1, "label": "Push (Recommended)"}, {"n": 2, "label": "Don't push"}]})
    event = answered_in_chat("q1 PLATFORM repo, cc/platform: push the login fix as a PR?", "Push, open PR")
    context = decisions.post_tool(conv, event)["hookSpecificOutput"]
    assert context["hookEventName"] == "PostToolUse"
    assert 'Sean answered q1 in chat: "Push, open PR"' in context["additionalContext"]
    assert "`mcp__bus__resolve` with id q1" in context["additionalContext"] and "1. Push (Recommended); 2. Don't push" in context["additionalContext"]
    assert [m["text"] for m in conv.pending["q1"]["thread"]] == ["Push, open PR"] and conv.pending["q2"]["thread"] == []
    assert decisions.post_tool(conv, event) is None

    monkeypatch.setattr(agents, "current_dialog", lambda agent: {"kind": "question", "question": "Create?", "options": [{"n": 1, "label": "Yes (Recommended)"}, {"n": 2, "label": "No"}]})
    assert 'with id q2 and answer "Yes (Recommended)"' in decisions.post_tool(conv, answered_in_chat("q2 pages: create the tables?", "Yes"))["hookSpecificOutput"]["additionalContext"]
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    conv.add_pending(agent="conv-pages", context="Rename?", choices=["Rename", "Keep"], thread=[], background="b")
    assert "it tells conv-pages" in decisions.post_tool(conv, answered_in_chat("q3: rename it?", "Rename"))["hookSpecificOutput"]["additionalContext"]
    assert decisions.post_tool(conv, answered_in_chat("Unrelated question?", "Sure")) is None


def test_unresolved_names_answered_decisions_until_resolved_or_noted(conv, monkeypatch):
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    assert decisions.unresolved(conv) is None
    decisions.post_tool(conv, answered_in_chat("q1 PLATFORM repo: push it?", "Push, open PR"))
    reason = decisions.unresolved(conv)
    assert 'q1: Sean answered "Push, open PR"' in reason and "`mcp__bus__resolve` with its id" in reason
    conv.add_to_thread("q1", "coordinator", "Which branch?")
    assert decisions.unresolved(conv) is None
    conv.add_to_thread("q1", "sean", "fix-redirect")
    assert decisions.unresolved(conv)
    conv.pop_pending("q1", "pushed")
    assert decisions.unresolved(conv) is None


def test_decision_ids_never_repeat(conv):
    conv.pop_pending("q1", "done")
    conv.pop_pending("q2", "done")
    assert conv.add_pending(context="Next?", choices=[], thread=[], background="b") == "q3"


def test_web_answer_answers_the_coordinators_matching_dialog(conv, monkeypatch):
    dialog = {"kind": "question", "question": "platform · conv-platform: push the login fix?", "options": [{"n": 1, "label": "Push and open PR (Recommended)"}, {"n": 2, "label": "Wait"}]}
    chosen, typed = [], []
    monkeypatch.setattr(agents, "current_dialog", lambda pane: dialog)
    monkeypatch.setattr(agents, "choose", lambda pane, text: chosen.append((pane, text)) or {"chose": text, "after": {"status": "working"}})
    monkeypatch.setattr(system, "to_coordinator", lambda slug, text, sean=False: typed.append(text) or {"told": text})
    result = system.answer_decision("conv", "q1", "Push and open PR")
    assert chosen == [("w2:p1", "Push and open PR")] and typed == [] and system.received(result) == "yes"

    assert system.received(system.answer_decision("conv", "q2", "Yes")) == "yes"
    assert typed[0].startswith("WEB>COORD: q2: Yes") and len(chosen) == 1

    assert system.received({"chose": "x", "after": {"status": "blocked", "stuck": True}}) == "stuck"
    assert system.received({"queued": "x", "pending": 1}) == "queued"
    assert system.received("never launched") == "never launched"


def test_a_question_asked_only_in_chat_becomes_a_decision_and_waits_on_sean(conv):
    from coordinator import decisions, web

    effort = conv

    event = {"hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion", "tool_input": {"questions": [
        {"question": "When is this Effort done?", "header": "Done", "multiSelect": False,
         "options": [{"label": "When pages ships", "description": "it waits for the pages release"}, {"label": "Now", "description": "it ends today"}]}]}}
    result = decisions.pre_tool(effort, event)
    (pid,) = [p for p, item in effort.pending.items() if item.get("asked_in_chat")]
    asked = result["hookSpecificOutput"]["updatedInput"]["questions"][0]
    assert result["hookSpecificOutput"]["permissionDecision"] == "allow" and asked["question"] == f"{pid} · When is this Effort done?"
    assert effort.pending[pid]["background"] == "Asked in chat: Done.\nWhen pages ships: it waits for the pages release\nNow: it ends today"
    assert effort.pending[pid]["choices"] == ["When pages ships", "Now"] and asked["options"] == event["tool_input"]["questions"][0]["options"]
    assert decisions.pre_tool(effort, {**event, "tool_input": {"questions": [asked]}}) is None and len(effort.pending) == len([*effort.pending])
    e = {"slug": effort.slug, "kind": "effort", "pending": effort.pending, "agents": [], "resolved": [], "activity": [], "coordinator": "blocked",
         "report": {"state": "working", "at": "2026-10-31T17:00:00+00:00", "summary": "s", "results": []}}
    assert '<span class="pill s-warn">blocked: Waiting on Sean</span>' in web._effort_view(e, "csrf")
    answer = {"hook_event_name": "PostToolUse", "tool_name": "AskUserQuestion", "tool_input": {"questions": [asked]},
              "tool_response": {"questions": [asked], "answers": {asked["question"]: "When pages ships"}}}
    context = decisions.post_tool(effort, answer)["hookSpecificOutput"]["additionalContext"]
    assert f"`mcp__bus__resolve` with id {pid}" in context and decisions.answered(effort.pending)[pid] == "When pages ships"


def test_every_decision_carries_its_background_and_older_ones_get_one_built(conv):
    before = dict(conv.pending)
    with pytest.raises(SystemExit, match="a Decision needs its background"):
        conv.add_pending(about="a", context="Pick?", choices=[], thread=[], background=" ")
    assert conv.pending == before
    pid = conv.add_pending(about="a", context="Pick?", choices=[], thread=[], background="Two pieces are ready.")
    assert decisions.background(conv.pending[pid]) == "Two pieces are ready."
    older = {"agent": "ops-api", "repo": "api", "change": "Deploys api 2.1"}
    assert decisions.background(older) == "Asked by ops-api in api.\nThe change: Deploys api 2.1"
