import time

import pytest

from conftest import inbox, register
from coordinator import bus, heartbeat, herdr, mirror, status, system, throttle, wake, web
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401
from test_web import pair, request, site  # noqa: F401


def test_the_page_shows_herdr_state_from_the_bus_not_from_herdr(dirs, monkeypatch):  # noqa: F811
    Effort.create("conv", "default").update_settings(coordinator_pane="w2:p1")
    monkeypatch.setattr(mirror, "MAX_AGE", 60)
    bus.write(["herdr"], {"at": time.time(), "ok": True, "spaces": {}, "overwatch_pane": None,
                          "agents": [{"pane_id": "w2:p1", "agent_status": "working", "agent_session": {"value": "s1"}}]})
    monkeypatch.setattr(herdr, "snapshot", lambda: pytest.fail("the page asked Herdr directly"))
    conv = next(e for e in web.overview() if e["slug"] == "conv")
    assert conv["coordinator"] == "working"


def test_a_stale_mirror_is_refreshed_from_herdr_and_saved_on_the_bus(monkeypatch):
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [{"pane_id": "w1:p1", "agent_status": "idle", "workspace_id": "w1"}], "workspaces": [], "tabs": []})
    monkeypatch.setattr(system, "overwatch_pane", lambda snap: "w1:p1")
    seen = mirror.view()
    assert seen["agents"][0]["agent_status"] == "idle" and bus.read(["herdr", "overwatch_pane"]) == "w1:p1"


def test_status_lines_heartbeats_and_the_latest_sample_are_bus_state():
    status.save("s1", {"line": "Writing tests", "checked": 1})
    assert status.view("s1")["line"] == "Writing tests" and bus.read(["status", "s1", "line"]) == "Writing tests"
    heartbeat.beat("overwatch")
    assert heartbeat.alive("overwatch") and bus.read(["heartbeats", "overwatch"])
    throttle.share({"at": throttle.now(), "machine": {"free_percent": 50}, "agents": []})
    assert throttle.latest()["machine"]["free_percent"] == 50


def test_message_receipts_show_on_request(site, monkeypatch):  # noqa: F811
    port, _ = site
    tokens = register(("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"), ("conv-api", "repo", "conv", "coord-conv", "w2:p1"))
    bus.call("send", to="conv-api", text="please rebase", auth=(tokens["coord-conv"], None))
    bus.call("send", to="lead", text="rebased", auth=(tokens["conv-api"], None))
    bus.call("wake.typed", agent="conv-api", wake="w1")
    bus.call("inbox", auth=(tokens["conv-api"], None))
    cookie = pair(port)
    status_code, _, body = request(port, "GET", "/receipts/conv-api", cookie=cookie)
    assert status_code == 200 and "Messages: conv-api" in body
    assert "please rebase" in body and "rebased" in body and body.count("read ") >= 1 and "not read yet" in body
    assert "w1" in body and "acknowledged" in body
    assert request(port, "GET", "/receipts/conv-api")[0] == 303


def test_seans_web_answer_goes_in_through_the_bus_as_his(dirs, monkeypatch):  # noqa: F811
    from coordinator import agents
    Effort.create("conv", "default").update_settings(coordinator_pane="w1:p1")
    register(("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"))
    pid = Effort("conv").add_pending(about="tables", context="Create them?", choices=["Yes", "No"], thread=[], background="b")
    monkeypatch.setattr(agents, "current_dialog", lambda pane: None)
    assert web.answer("conv", pid, "Yes") == {"sent": 1, "to": "coord-conv"}
    message = bus.get().call("inbox", auth=(None, None), id="coord-conv")[0]
    assert message["from"] == "sean" and message["text"].startswith("WEB>COORD: q1: Yes")
    with pytest.raises(bus.Refused, match="only the Web Page"):
        bus.call("send", to="coord-conv", text="x", sean=True, auth=(identity_token("coord-conv"), None))


def identity_token(agent_id):
    from coordinator import identity
    return identity.launch(agent_id, "coordinator", "conv", "overwatch")["token"]
