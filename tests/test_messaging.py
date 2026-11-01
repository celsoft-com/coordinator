import pytest

from conftest import add
from coordinator import messages
from coordinator.model import SEAN, SessionKind
from coordinator.system import Refused

A, B = "acme/api@a", "acme/api@b"


@pytest.fixture
def two(system):
    add(system, "sa", repo="acme/api", key="a")
    add(system, "sb", repo="acme/api", key="b")
    return system


def test_a_message_reaches_a_lane_and_is_read_once(two):
    assert two.messaging.send(A, "message", {"to": B, "text": "hello"})["to"] == B
    got = two.messaging.send(B, "read", {})
    assert [(m["from"], m["body"]["text"]) for m in got["messages"]] == [(A, "hello")]
    assert two.messaging.send(B, "read", {}) == {"messages": []}
    assert two.bus.snapshot().messages[0].delivered


def test_a_message_to_a_lane_the_bus_never_knew_is_refused(two):
    with pytest.raises(Refused, match="no record of the lane acme/api@nowhere"):
        two.messaging.send(A, "message", {"to": "acme/api@nowhere", "text": "x"})
    with pytest.raises(messages.Invalid, match="is not a lane address"):
        two.messaging.send(A, "message", {"to": "sb", "text": "x"})


def test_a_message_can_say_which_issue_it_is_about(two):
    two.issues.open(A, "fix-login", "Fix login", "", None)
    two.messaging.send(A, "message", {"to": B, "text": "see this", "about": "acme/api#fix-login"})
    assert two.messaging.send(B, "read", {})["messages"][0]["body"]["about"] == "acme/api#fix-login"
    with pytest.raises(Refused, match="no issue acme/api#nope"):
        two.messaging.send(A, "message", {"to": B, "text": "x", "about": "acme/api#nope"})


def test_a_message_to_sean_is_kept_for_the_page(two):
    two.messaging.send(A, "message", {"to": SEAN, "text": "done"})
    assert two.bus.snapshot().messages[-1].to == SEAN


def test_status_is_shown_and_logged(two):
    two.messaging.send(A, "status", {"text": "reading"})
    assert two.bus.session("sa").status == "reading" and two.bus.snapshot().messages[-1].type == "status"


def test_start_and_stop_are_logged_by_lane_address(two):
    out = two.messaging.send(A, "start", {"type": "free", "key": "fix-login", "task": "x"})
    assert out["started"] == "acme/api@fix-login" and two.bus.snapshot().messages[-1].started == "acme/api@fix-login"
    two.messaging.send(SEAN, "stop", {"to": "acme/api@fix-login"})
    assert two.bus.snapshot().messages[-1].body == {"to": "acme/api@fix-login"}


def test_a_catalog_change_is_a_message_to_every_running_lane_read_with_the_new_catalog(two):
    add(two, "u", kind=SessionKind.USER)
    two.messaging.announce_catalog()
    assert [m.to for m in two.bus.snapshot().messages if m.type == "catalog"] == [A, B]
    got = two.messaging.send(A, "read", {})
    assert got["messages"] == [] and got["catalog"].startswith("The bus catalog changed.")
    assert "catalog" not in two.messaging.send(A, "read", {})


def test_a_restart_with_changed_types_announces_the_catalog_and_an_unchanged_one_does_not(tmp_path):
    from coordinator.bus import Bus
    from coordinator.model import Session
    from coordinator.system import System
    bus = Bus(tmp_path / "bus.json")
    System(bus, tmp_path, "http://x", launches=False)
    bus.add_session(Session(id="sa", kind=SessionKind.AGENT, repo="acme/api", key="a"))
    System(bus, tmp_path, "http://x", launches=False)
    assert not [m for m in bus.snapshot().messages if m.type == "catalog"]
    bus.state.catalog_fingerprint = "an older catalog"
    System(bus, tmp_path, "http://x", launches=False)
    assert [m.to for m in bus.snapshot().messages if m.type == "catalog"] == [A]


def test_a_bad_body_never_reaches_a_handler(two):
    with pytest.raises(messages.Invalid):
        two.messaging.send(A, "start", {"type": "free"})
