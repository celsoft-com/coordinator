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
