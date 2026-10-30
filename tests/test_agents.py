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
