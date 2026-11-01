import json

import pytest

from conftest import register
from coordinator import agents, bus, launch

from test_web import pair, request, site  # noqa: F401


def test_sean_changes_a_roles_model_and_every_launch_and_running_agent_follows(monkeypatch):
    queued = []
    monkeypatch.setattr(agents, "queue", lambda pane, text: queued.append((pane, text)))
    register(("conv-api", "repo", "conv", "coord-conv", "w2:p1"), ("conv-web", "repo", "conv", "coord-conv", "w3:p1"))
    assert launch.expected("repo")["model"] == "opus"
    result = launch.set_model("repo", "sonnet")
    assert launch.expected("repo")["model"] == "sonnet" and launch.claude_args("repo")[:2] == ["--model", "sonnet"]
    assert sorted(queued) == [("w2:p1", "/model sonnet"), ("w3:p1", "/model sonnet")] and result["model"] == "sonnet"
    assert launch.plan_check(launch.expected("repo"), ["claude", "--model", "opus"], None)["exit"]
    with pytest.raises(bus.Refused, match="model must be one of"):
        launch.set_model("repo", "gpt")
    tokens = register(("coord-conv", "coordinator", "conv", "overwatch"))
    with pytest.raises(bus.Refused, match="only Sean"):
        bus.call("model.set", role="repo", model="haiku", auth=(tokens["coord-conv"], None))


def test_the_bus_records_each_agents_model_and_remote_control():
    register(("coord-conv", "coordinator", "conv", "overwatch"))
    launch.record("s-coord-conv", {"at": "t", "model": "opus", "remote_control": "coord-conv", "problems": []})
    assert bus.call("agent.get", id="coord-conv")["launch"]["remote_control"] == "coord-conv"
    assert launch.state("s-coord-conv") == {"model": "opus", "remote_control": "coord-conv"}


def test_the_models_view_lets_sean_change_a_model(site, monkeypatch):  # noqa: F811
    port, _ = site
    monkeypatch.setattr(agents, "queue", lambda pane, text: None)
    cookie = pair(port)
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert 'href="#models"' in body and 'id="b-models"' in body and 'name="role" value="planner"' in body
    csrf = body.split('name="csrf" value="')[1].split('"')[0]
    status, headers, _ = request(port, "POST", "/model", {"role": "planner", "model": "haiku", "csrf": csrf}, cookie=cookie)
    assert status == 303 and headers["Location"] == "/#models" and launch.model_for("planner") == "haiku"
    assert request(port, "POST", "/model", {"role": "planner", "model": "x", "csrf": csrf}, cookie=cookie)[0] == 400
