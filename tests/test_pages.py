import json

import pytest

from conftest import register
from coordinator import actions, bus, cli, effort as effort_mod, identity, repair
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401

OVERWATCH = {"id": "overwatch", "role": "overwatch", "effort": ""}
MAINTAINER = {"id": "maintainer", "role": "maintainer", "effort": ""}


def test_a_token_naming_no_page_is_refused_and_makes_none(dirs):  # noqa: F811
    Effort.open_maintenance("bus-repair")
    Effort.create("conv", "default")
    # 2026-11-01: decide naming a Maintenance Effort that did not exist made one and posted q1 on it.
    with pytest.raises(SystemExit, match=r"no Maintenance Effort 'maintenance:no-such'.*maintenance:bus-repair.*only `coord new`"):
        Effort.current("maintenance:no-such")
    with pytest.raises(SystemExit, match=r"no Effort 'nope': the Efforts are conv"):
        Effort.current("nope")
    assert Effort.maintenance_all() == ["bus-repair"] and Effort.all() == ["conv"]
    assert not (effort_mod.MAINTENANCE / "no-such").exists()
    # The permanent pages and the Overwatcher's are always there.
    assert Effort.current("harness:").exists and Effort.current("architect:").exists and Effort.current("").exists


def test_every_effort_tool_refuses_an_unknown_token_before_it_runs(dirs):  # noqa: F811
    Effort.open_maintenance("bus-repair")
    tokens = register(("maintainer", "maintainer", "", "overwatch", "w1:p2"))
    me = {**bus.call("identify", auth=(tokens["maintainer"], None)), "token": tokens["maintainer"]}
    decide = {"about": "a", "context": "c", "background": "b", "choice": ["Yes"]}
    with pytest.raises(bus.Refused, match="no Maintenance Effort 'maintenance:no-such-effort-check'"):
        actions.check("decide", me, {"effort": "no-such-effort-check", **decide})
    assert actions.check("decide", me, {"effort": "bus-repair", **decide}) == "maintenance:bus-repair"
    assert Effort.maintenance_all() == ["bus-repair"]


def test_work_add_refuses_a_page_that_does_not_exist(dirs):  # noqa: F811
    identity.launch("maintainer", "maintainer", "", "overwatch")
    with pytest.raises(bus.Refused, match="no Maintenance Effort 'maintenance:ghost'"):
        bus.call("work.add", effort="ghost", piece="p1", text="Build p1.", lead="maintainer")
    Effort.open_maintenance("ghost")
    assert bus.call("work.add", effort="ghost", piece="p1", text="Build p1.", lead="maintainer")["effort"] == "maintenance:ghost"


def test_page_remove_takes_away_a_page_made_by_mistake_and_keeps_its_state(dirs):  # noqa: F811
    work = Effort.open_maintenance("no-such-effort-check")
    work.add_pending(agent="maintainer", about="x", context="c", choices=["A"], thread=[], background="b")
    with pytest.raises(bus.Refused, match="only the Overwatcher or the Maintainer"):
        repair.page_remove({"id": "coord-conv", "role": "coordinator", "effort": "conv"}, "maintenance:no-such-effort-check", "typo")
    with pytest.raises(bus.Refused, match="Maintainer removes only Maintenance Effort pages"):
        repair.page_remove(MAINTAINER, "conv", "typo")
    with pytest.raises(bus.Refused, match="permanent page"):
        repair.page_remove(OVERWATCH, "harness:", "typo")
    with pytest.raises(bus.Refused, match="no Maintenance Effort 'maintenance:other'"):
        repair.page_remove(OVERWATCH, "maintenance:other", "typo")
    with pytest.raises(bus.Refused, match="in use.*Decisions q1 are open"):
        repair.page_remove(MAINTAINER, "maintenance:no-such-effort-check", "typo")
    work.pop_pending("q1", "made by mistake")
    work.enlist("w1", pane_id="w9:p1", role="maintenance")
    identity.launch("w1", "maintenance", "maintenance:no-such-effort-check", "maintainer")
    with pytest.raises(bus.Refused, match="Roster holds w1; w1 still run on it"):
        repair.page_remove(MAINTAINER, "maintenance:no-such-effort-check", "typo")
    work.discharge("w1")
    bus.call("agent.state", id="w1", to="exited")
    with pytest.raises(bus.Refused, match="name why"):
        repair.page_remove(MAINTAINER, "maintenance:no-such-effort-check", " ")
    result = repair.page_remove(MAINTAINER, "maintenance:no-such-effort-check", "decide named a slug that did not exist")
    assert result["removed"] == "maintenance:no-such-effort-check" and Effort.maintenance_all() == []
    assert not (effort_mod.MAINTENANCE / "no-such-effort-check").exists()
    kept = repair.REMOVED / "maintenance"
    [folder] = list(kept.iterdir())
    assert json.loads((folder / "state.json").read_text())["resolved"][0]["id"] == "q1" and str(folder) == result["kept"]
    logged = [e for e in Effort.overwatch().journal(20) if e["event"] == "page-removed"]
    assert logged[-1]["token"] == "maintenance:no-such-effort-check" and logged[-1]["by"] == "maintainer"


def test_coord_repair_page_remove_parses():
    args = cli.parser().parse_args(["repair", "page_remove", "maintenance:no-such-effort-check", "made by mistake"])
    assert (args.tool, args.effort_token, args.why) == ("page_remove", "maintenance:no-such-effort-check", "made by mistake")
