import json

from coordinator.bus import Bus, token_hash
from coordinator.model import Session, SessionState


def test_sessions_sean_started_himself_in_an_older_bus_are_dropped_on_load(tmp_path):
    path = tmp_path / "bus.json"
    path.write_text(json.dumps({"sessions": {
        "a": {"id": "a", "key": "work", "kind": "agent", "repo": "acme/api", "wired": False},
        "u": {"id": "u", "key": "mine", "kind": "user", "title": "my work", "cwd": "/x"}}}))
    assert [s.id for s in Bus(path).sessions()] == ["a"]


def test_the_bus_survives_a_restart_typed(tmp_path):
    bus = Bus(tmp_path / "bus.json")
    bus.add_session(Session(id="a", token=token_hash("t")))
    bus.record("sean", "a", "message", {"to": "a", "text": "hi"})
    again = Bus(tmp_path / "bus.json")
    assert again.session("a").state is SessionState.STARTING
    assert [(m.sender, m.body["text"]) for m in again.pending("a")] == [("sean", "hi")]
    assert '"from": "sean"' in (tmp_path / "bus.json").read_text()
    assert again.by_token("t").id == "a" and again.by_token("nope") is None


def test_a_bad_state_value_is_refused():
    import pytest
    from pydantic import ValidationError
    bus = Bus(None)
    bus.add_session(Session(id="a"))
    with pytest.raises(ValidationError):
        bus.update_session("a", state="sleeping")
