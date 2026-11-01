import argparse
import time

import pytest

from conftest import inbox, register
from coordinator import agents, bus, cli, herdr, liveness, wake, web
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401


@pytest.fixture
def team(dirs, monkeypatch):  # noqa: F811
    typed = []
    monkeypatch.setattr(agents, "status", lambda pane: "idle")
    monkeypatch.setattr(agents, "at_prompt", lambda pane: True)
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: typed.append(pane))
    Effort.create("conv", "default")
    Effort.create("ops", "default")
    tokens = register(("overwatch", "overwatch", "", None, "w1:p1"), ("coord-conv", "coordinator", "conv", "overwatch", "w2:p1"),
                      ("conv-api", "repo", "conv", "coord-conv", "w2:p2"), ("coord-ops", "coordinator", "ops", "overwatch", "w3:p1"))
    return typed, tokens


def test_a_paused_effort_is_neither_woken_nor_routed_to_until_resumed(team, capsys):
    typed, tokens = team
    bus.call("send", to="conv-api", text="before the pause")
    cli.cmd_pause(argparse.Namespace(slug="conv"))
    assert bus.call("paused", effort="conv")["by"] == "sean"
    assert wake.step()["woken"] == []
    with pytest.raises(bus.Refused, match="Sean paused Effort conv; nothing paused or stopped is routed to"):
        bus.call("send", to="coord-conv", text="x", auth=(tokens["overwatch"], None))
    assert bus.call("publish", type="files", files=[".claude/skills/coordinate/SKILL.md"], commits=["a b"])["to"] == ["coord-ops"]
    flagged = liveness.step(time.time() + 10 * liveness.LIMITS["coordinator"])
    assert "coord-ops" in flagged and not {"coord-conv", "conv-api"} & set(flagged)
    cli.cmd_resume(argparse.Namespace(slug="conv"))
    assert "conv-api" in wake.step()["woken"] and "w2:p2" in typed


def test_the_whole_system_paused_holds_everyone_but_the_overwatcher(team):
    typed, tokens = team
    for agent_id in ("overwatch", "coord-ops"):
        bus.call("send", to=agent_id, text="hello")
    cli.cmd_pause(argparse.Namespace(slug=None))
    assert wake.step()["woken"] == ["overwatch"]
    with pytest.raises(bus.Refused, match="paused the whole system"):
        bus.call("send", to="coord-ops", text="x")
    cli.cmd_resume(argparse.Namespace(slug=None))
    assert wake.step()["woken"] == ["coord-ops"]


def test_a_stopped_effort_or_agent_is_held(team):
    typed, tokens = team
    Effort("ops").update_settings(stopped="2026-11-01T00:00:00+00:00")
    with pytest.raises(bus.Refused, match="Sean stopped Effort ops"):
        bus.call("send", to="coord-ops", text="x")
    bus.call("agent.state", id="conv-api", to="stopping")
    bus.call("agent.state", id="conv-api", to="stopped")
    with pytest.raises(bus.Refused, match="conv-api is stopped"):
        bus.call("send", to="conv-api", text="x")


def test_only_sean_the_overwatcher_or_its_own_coordinator_pauses_an_effort(team):
    typed, tokens = team
    with pytest.raises(bus.Refused, match="its own Effort"):
        bus.call("pause", effort="ops", auth=(tokens["coord-conv"], None))
    bus.call("pause", effort="conv", auth=(tokens["coord-conv"], None))
    with pytest.raises(bus.Refused, match="only Sean"):
        bus.call("pause", effort="conv", on=False, auth=(tokens["conv-api"], None))


def test_the_page_says_an_effort_is_paused(team, monkeypatch):
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [], "workspaces": [], "tabs": []})
    cli.cmd_pause(argparse.Namespace(slug="conv"))
    conv = next(e for e in web.overview() if e["slug"] == "conv")
    assert conv["paused"] and "Paused by Sean" in web._effort_view(conv, "csrf")


@pytest.mark.parametrize("token, key", [("conv", ["efforts", "conv"]), ("maintenance:bus", ["maintenance", "bus"]),
                                        ("harness:", ["harness"]), ("architect:", ["architect"])])
def test_pause_writes_the_settings_every_kind_of_page_reads_even_when_empty(team, token, key):
    Effort.maintenance("bus")
    Effort.harness()
    Effort.architect()
    bus.remove(key, "settings")
    bus.call("pause", effort=token)
    assert bus.read([*key, "settings", "paused"])["by"] == "sean"
    assert bus.call("paused", effort=token)["by"] == "sean"
    assert token in bus.call("pause.show")["efforts"]
    bus.call("pause", effort=token, on=False)
    assert bus.call("paused", effort=token) is None


@pytest.mark.parametrize("token", ["nope", "maintenance:nope", "plan:conv", ""])
def test_pause_refuses_a_token_that_names_no_page(team, token):
    with pytest.raises(bus.Refused, match=f"no page {token!r} to pause"):
        bus.call("pause", effort=token)
    assert bus.call("pause.show")["efforts"] == {}
