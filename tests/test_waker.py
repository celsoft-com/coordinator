from conftest import add
from coordinator.model import SEAN, SessionKind, SessionState


def test_an_idle_lane_with_mail_is_woken_once_and_a_dialog_is_skipped(system, herdr):
    herdr.blocked = {"w1:p9"}
    add(system, "b", repo="acme/api", key="b", pane="w1:p2", state=SessionState.IDLE)
    add(system, "busy", repo="acme/api", key="busy", pane="w1:p3", state=SessionState.WORKING)
    add(system, "dialog", repo="acme/api", key="dialog", pane="w1:p9", state=SessionState.IDLE)
    add(system, "mine", kind=SessionKind.USER, pane="w1:p4", state=SessionState.IDLE)
    for lane in ("b", "busy", "dialog"):
        system.messaging.send(SEAN, "message", {"to": f"acme/api@{lane}", "text": "hi"})
    assert system.waker.step() == ["acme/api@b"]
    assert herdr.woken == [("w1:p2", "BUS: 1 new from sean. Read them with the bus send tool, type read.")]
    assert system.waker.step() == []
    system.messaging.send("acme/api@b", "read", {})
    system.messaging.send(SEAN, "message", {"to": "acme/api@b", "text": "again"})
    assert system.waker.step() == ["acme/api@b"]
