from coordinator.bus import Bus, token_hash
from coordinator.model import Session, SessionKind, SessionState


def test_the_bus_survives_a_restart_typed(tmp_path):
    bus = Bus(tmp_path / "bus.json")
    bus.add_session(Session(id="a", kind=SessionKind.AGENT, token=token_hash("t")))
    bus.record("sean", "a", "message", {"to": "a", "text": "hi"})
    again = Bus(tmp_path / "bus.json")
    assert again.session("a").kind is SessionKind.AGENT and again.session("a").state is SessionState.STARTING
    assert [(m.sender, m.body["text"]) for m in again.pending("a")] == [("sean", "hi")]
    assert '"from": "sean"' in (tmp_path / "bus.json").read_text()
    assert again.by_token("t").id == "a" and again.by_token("nope") is None


def test_a_bad_state_value_is_refused():
    import pytest
    from pydantic import ValidationError
    bus = Bus(None)
    bus.add_session(Session(id="a", kind=SessionKind.AGENT))
    with pytest.raises(ValidationError):
        bus.update_session("a", state="sleeping")
