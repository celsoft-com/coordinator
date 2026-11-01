from conftest import add
from coordinator.model import SEAN, SessionKind, SessionState


def test_an_idle_session_with_mail_is_woken_once_and_a_dialog_is_skipped(system, herdr):
    herdr.blocked = {"w1:p9"}
    add(system, "b", pane="w1:p2", state=SessionState.IDLE)
    add(system, "busy", pane="w1:p3", state=SessionState.WORKING)
    add(system, "dialog", pane="w1:p9", state=SessionState.IDLE)
    add(system, "unwired", kind=SessionKind.USER, pane="w1:p4", state=SessionState.IDLE)
    for to in ("b", "busy", "dialog", "unwired"):
        system.messaging.send(SEAN, "message", {"to": to, "text": "hi"})
    assert system.waker.step() == ["b"]
    assert herdr.woken == [("w1:p2", "BUS: 1 new from sean. Read them with the bus send tool, type read.")]
    assert system.waker.step() == []
    system.messaging.send("b", "read", {})
    system.messaging.send(SEAN, "message", {"to": "b", "text": "again"})
    assert system.waker.step() == ["b"]
