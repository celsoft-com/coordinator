from coordinator import agents, herdr
from coordinator.screen import dialog

from test_screen import TYPED

ASKED = TYPED.replace("  1. Red", "❯ 1. Red").replace("❯ 3. Green please", "  3. Type something.")


def test_choose_free_text_presses_enter_until_submitted(monkeypatch):
    screens = iter([ASKED, TYPED, TYPED, TYPED, TYPED, TYPED, None])
    keys = []
    monkeypatch.setattr(agents.time, "sleep", lambda s: None)
    monkeypatch.setattr(agents, "current_dialog", lambda t: (s := next(screens)) and dialog(s))
    monkeypatch.setattr(herdr, "call", lambda *a: {"agent": {"pane_id": "w1:p1"}})
    monkeypatch.setattr(herdr, "send_text", lambda pane, text: keys.append(("text", text)))
    monkeypatch.setattr(herdr, "send_keys", lambda target, k: keys.append(tuple(k)))
    assert agents.choose("demo", "Green please") == {"typed": "Green please"}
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
    result = agents.send("coord-conv", "From Overwatch: System update landed.", hold=0)
    assert result["pending"] == 1 and "queued" in result
    assert typed == []
    agents.send("coord-conv", "From Sean (web) on q1: yes", hold=0)
    assert agents.flush_all() == {} and typed == []

    state["screen"] = DONE
    assert agents.flush_all() == {"w2D:pD": ["From Overwatch: System update landed.", "From Sean (web) on q1: yes"]}
    assert typed == [("w2D:pD", "From Overwatch: System update landed."), ("w2D:pD", "From Sean (web) on q1: yes")]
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
