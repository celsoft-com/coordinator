import pytest

from conftest import add
from coordinator import messages
from coordinator.model import SEAN
from coordinator.system import Refused


def test_a_message_reaches_any_live_session_and_is_read_once(system):
    add(system, "a")
    add(system, "b")
    assert system.messaging.send("a", "message", {"to": "b", "text": "hello"})["to"] == "b"
    got = system.messaging.send("b", "read", {})
    assert [(m["from"], m["from_key"], m["body"]["text"]) for m in got["messages"]] == [("a", "session", "hello")] and "catalog" in got
    assert system.messaging.send("b", "read", {}) == {"messages": []}
    assert system.bus.snapshot().messages[0].delivered


def test_the_catalog_comes_with_a_read_again_only_when_it_changed(system):
    add(system, "a")
    system.messaging.send("a", "read", {})
    assert "catalog" not in system.messaging.send("a", "read", {})
    system.bus.bump_catalog()
    assert system.messaging.send("a", "read", {})["catalog"].startswith("The bus catalog changed.")


def test_a_message_to_an_unknown_or_ended_session_is_refused(system):
    add(system, "a")
    with pytest.raises(Refused, match="no Session"):
        system.messaging.send("a", "message", {"to": "nobody", "text": "x"})
    add(system, "gone", ended="2026-01-01T00:00:00+00:00")
    with pytest.raises(Refused, match="ended"):
        system.messaging.send("a", "message", {"to": "gone", "text": "x"})


def test_a_message_to_sean_is_kept_for_the_page(system):
    add(system, "a")
    system.messaging.send("a", "message", {"to": SEAN, "text": "done"})
    assert system.bus.snapshot().messages[-1].to == SEAN


def test_status_is_shown_and_logged(system):
    add(system, "a")
    system.messaging.send("a", "status", {"text": "reading"})
    assert system.bus.session("a").status == "reading" and system.bus.snapshot().messages[-1].type == "status"


def test_start_and_stop_are_logged_with_what_they_did(system, tmp_path):
    add(system, "a", cwd=str(tmp_path), repo="acme/api")
    out = system.messaging.send("a", "start", {"type": "free", "key": "fix-login", "task": "x"})
    assert out["key"] == "fix-login" and system.bus.snapshot().messages[-1].started == out["started"]
    system.messaging.send(SEAN, "stop", {"to": out["started"]})
    assert system.bus.snapshot().messages[-1].body == {"to": out["started"]}


def test_a_bad_body_never_reaches_a_handler(system):
    with pytest.raises(messages.Invalid):
        system.messaging.send("a", "start", {"type": "free"})
