from coordinator import agents, herdr
from coordinator.screen import dialog

from test_screen import TYPED

ASKED = TYPED.replace("  1. Red", "❯ 1. Red").replace("❯ 3. Green please", "  3. Type something.")


def test_choose_free_text_presses_enter_until_submitted(monkeypatch):
    screens = iter([ASKED, TYPED, TYPED, TYPED, TYPED, TYPED, None])
    keys = []
    monkeypatch.setattr(agents.time, "sleep", lambda s: None)
    monkeypatch.setattr(agents, "current_dialog", lambda t: (s := next(screens)) and dialog(s))
    monkeypatch.setattr(herdr, "call", lambda *a: {"agent": {"pane_id": "w1:p1", "agent_status": "working"}})
    monkeypatch.setattr(herdr, "send_text", lambda pane, text: keys.append(("text", text)))
    monkeypatch.setattr(herdr, "send_keys", lambda target, k: keys.append(tuple(k)))
    assert agents.choose("demo", "Green please") == {"typed": "Green please", "after": {"status": "working"}}
    assert keys == [("down", "down"), ("text", "Green please"), ("enter",), ("enter",)]


def test_transcript_said_takes_text_after_last_prompt(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(agents, "PROJECTS", tmp_path)
    (tmp_path / "-r-pages").mkdir()
    entries = [
        {"type": "user", "message": {"content": "old prompt"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "old answer"}]}},
        {"type": "user", "message": {"content": "explain then ask"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "- Red: bold"}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "content": "x"}]}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "- Blue: calm"}, {"type": "tool_use", "name": "AskUserQuestion"}]}},
    ]
    (tmp_path / "-r-pages" / "s1.jsonl").write_text("\n".join(json.dumps(e) for e in entries))
    assert agents.transcript_said("/r/pages", "s1") == "- Red: bold\n- Blue: calm"
    assert agents.transcript_said("/r/pages", "nope") is None


def fake_pane(monkeypatch, tmp_path, screens):
    monkeypatch.setattr(agents, "OUTBOX", tmp_path / "outbox.json")
    monkeypatch.setattr(agents.time, "sleep", lambda s: None)
    typed = []
    state = {"screen": screens[0]}
    monkeypatch.setattr(herdr, "call", lambda *a: {"agent": {"pane_id": "w2D:pD", "agent_status": "blocked" if dialog(state["screen"]) else "idle"}})
    monkeypatch.setattr(herdr, "visible", lambda pane: state["screen"])
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: typed.append((pane, text)))
    return state, typed


def test_send_holds_message_while_question_is_open(monkeypatch, tmp_path):
    from test_screen import DONE, EXPLAINED

    state, typed = fake_pane(monkeypatch, tmp_path, [EXPLAINED])
    result = agents.send("coord-conv", "OW>COORD: System update landed.", hold=0)
    assert result["pending"] == 1 and "queued" in result
    assert typed == []
    agents.send("coord-conv", "WEB>COORD: q1: yes", hold=0)
    assert agents.flush_all() == {} and typed == []

    state["screen"] = DONE
    assert agents.flush_all() == {"w2D:pD": ["OW>COORD: System update landed.", "WEB>COORD: q1: yes"]}
    assert typed == [("w2D:pD", "OW>COORD: System update landed."), ("w2D:pD", "WEB>COORD: q1: yes")]
    assert agents.flush_all() == {}


def test_send_checks_screen_even_when_status_is_not_blocked(monkeypatch, tmp_path):
    from test_screen import DONE, EXPLAINED

    state, typed = fake_pane(monkeypatch, tmp_path, [DONE])
    monkeypatch.setattr(herdr, "call", lambda *a: {"agent": {"pane_id": "w2D:pD", "agent_status": "working"}})
    state["screen"] = EXPLAINED
    assert agents.send("coord-conv", "hello", hold=0)["pending"] == 1
    state["screen"] = DONE
    assert agents.send("coord-conv", "again", hold=0) == {"told": "again"}
    assert [t for _, t in typed] == ["hello", "again"]


def scripted_pane(monkeypatch, screen, on_keys):
    from coordinator import llm

    state = {"screen": screen, "status": "blocked", "seq": 1, "keys": []}
    monkeypatch.setattr(agents.time, "sleep", lambda s: None)
    monkeypatch.setattr(llm, "condense", lambda text, limit: text)
    monkeypatch.setattr(herdr, "call", lambda *a: {"agent": {"pane_id": "w2D:pD", "agent_status": state["status"], "state_change_seq": state["seq"], "cwd": "/x"}})
    monkeypatch.setattr(herdr, "visible", lambda target: state["screen"])
    monkeypatch.setattr(herdr, "read", lambda target, n: state["screen"])

    def keys(target, k):
        state["keys"].append(tuple(k))
        on_keys(state)

    monkeypatch.setattr(herdr, "send_keys", keys)
    return state


def test_multi_question_brief_choose_each_then_submit(monkeypatch):
    from test_screen import DONE, MULTI_FIRST, MULTI_SECOND, REVIEW

    flow = iter([MULTI_SECOND, REVIEW, None])

    def advance(state):
        nxt = next(flow)
        state["screen"], state["status"] = (nxt, "blocked") if nxt else (DONE, "working")

    state = scripted_pane(monkeypatch, MULTI_FIRST, advance)
    b = agents.brief("cc-platform")
    assert (b["need"], b["part"], b["questions"]) == ("question", "1 of 2", ["Push", "Servers"])

    first = agents.choose("cc-platform", "Yes, push it")
    assert first["chose"] == "Yes, push it"
    assert (first["after"]["next"]["part"], first["after"]["next"]["question"]) == ("2 of 2", "Stop the two leftover dev servers on ports 3000 and 3001?")

    second = agents.choose("cc-platform", "2")
    review = second["after"]["next"]
    assert (review["need"], review["part"], review["options"]) == ("review", "all 2 answered", ["1. Submit answers", "2. Cancel"])
    assert review["answers"][1] == "Stop the two leftover dev servers on ports 3000 and 3001? → Leave them running"

    with __import__("pytest").raises(agents.AgentError, match="Submit answers"):
        agents.choose("cc-platform", "Yes")
    assert agents.choose("cc-platform", "Submit answers") == {"chose": "Submit answers", "after": {"status": "working"}}
    assert state["keys"] == [("enter",), ("down", "enter"), ("enter",)]


def test_choose_flags_an_agent_that_stays_on_the_dialog(monkeypatch):
    from test_screen import REVIEW

    scripted_pane(monkeypatch, REVIEW, lambda state: None)
    after = agents.choose("cc-platform", "1")["after"]
    assert after["stuck"] is True and after["status"] == "blocked"
    assert after["screen"]["need"] == "review"


def test_deliver_at_prompt_checks_the_agent_started_working(monkeypatch, tmp_path):
    from test_screen import DONE

    monkeypatch.setattr(agents, "OUTBOX", tmp_path / "outbox.json")
    state = scripted_pane(monkeypatch, DONE, lambda state: None)
    state["status"] = "done"
    prompted = []

    def prompt(pane, text):
        prompted.append(text)
        state["status"], state["seq"] = "working", state["seq"] + 1

    monkeypatch.setattr(herdr, "prompt", prompt)
    assert agents.deliver("cc-platform", "Go ahead") == {"told": "Go ahead", "after": {"status": "working"}}
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: None)
    state["status"] = "done"
    after = agents.deliver("cc-platform", "Again")["after"]
    assert after["stuck"] is True and after["status"] == "done"


def test_read_uses_visible_screen_when_blocked_and_strips_panel(monkeypatch, capsys):
    import argparse

    from coordinator import cli
    from test_screen import QUESTION, SIDE_PANEL, beside_panel

    state = {"status": "blocked"}
    monkeypatch.setattr(agents, "status", lambda target: state["status"])
    monkeypatch.setattr(herdr, "visible", lambda target: beside_panel(QUESTION))
    monkeypatch.setattr(herdr, "read", lambda target, n: SIDE_PANEL)
    cli.cmd_read(argparse.Namespace(agent="cc-platform", lines=80, visible=False))
    shown = capsys.readouterr().out
    assert "Do you prefer red or blue?" in shown and "/trip" not in shown
    state["status"] = "working"
    cli.cmd_read(argparse.Namespace(agent="cc-platform", lines=80, visible=False))
    assert "I've hit two platform gaps" in (shown := capsys.readouterr().out) and "/trip" not in shown
    cli.cmd_read(argparse.Namespace(agent="cc-platform", lines=80, visible=True))
    assert "Do you prefer red or blue?" in capsys.readouterr().out


def test_coordinate_skill_gives_agents_the_same_terms_as_the_code():
    from pathlib import Path
    skill = (Path(__file__).parent.parent / ".claude" / "skills" / "coordinate" / "SKILL.md").read_text()
    assert agents.TERMS in skill and agents.TERMS in agents.AGENT_RULES


def test_repo_agents_are_told_to_ask_before_every_push():
    assert "Ask Sean before every push" in agents.AGENT_RULES
