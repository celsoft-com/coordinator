import json
import sys

import pytest

from coordinator import bus, cli, herdr, identity, web, workqueue
from coordinator.effort import Effort


def as_(session, name, **args):
    return bus.get().call(name, auth=(None, session), **args)


@pytest.fixture
def leads():
    for agent_id, role, lead in (("maintainer", "maintainer", "overwatch"), ("coord-conv", "coordinator", "overwatch")):
        identity.launch(agent_id, role, "", lead)
        identity.claim(agent_id, f"s-{agent_id}")
    # work.add refuses a page that does not exist (pages.py).
    for slug in ("bus-repair", "architect-meetings"):
        Effort.open_maintenance(slug)


def add(piece, priority="other", **kw):
    return as_("s-maintainer", "work.add", effort=kw.pop("effort", "bus-repair"), piece=piece, text=f"Build {piece}.", priority=priority, **kw)


def order(lead="maintainer"):
    return [i["piece"] for i in bus.call("work.list", lead=lead)]


def test_items_keep_priority_bands_bus_first_then_web_then_the_rest(leads):
    first = add("restart-quiet")
    assert (first["id"], first["effort"], first["state"], first["position"], first["lead"]) == ("k1", "maintenance:bus-repair", "queued", 1, "maintainer")
    add("page-poll", "web")
    add("gap14", "bus")
    add("queue", "bus")
    assert order() == ["gap14", "queue", "page-poll", "restart-quiet"]
    # The same open piece is never queued twice, so routing again or moving a queue on twice changes nothing.
    again = add("queue", "bus")
    assert again["exists"] and again["id"] == "k4" and len(order()) == 4
    with pytest.raises(SystemExit, match="priority is one of"):
        add("x", "urgent")


def test_quality_is_the_first_band_above_bus(leads):
    add("restart-quiet")
    add("gap14", "bus")
    add("page-truth", "quality")
    assert order() == ["page-truth", "gap14", "restart-quiet"]
    as_("s-maintainer", "work.move", id="k1", priority="quality")
    assert order() == ["page-truth", "restart-quiet", "gap14"]


def test_the_freeze_keeps_new_features_from_starting_until_lifted(leads):
    identity.launch("overwatch", "overwatch", "", None)
    identity.claim("overwatch", "s-overwatch")
    add("feature")
    add("page-truth", "quality")
    with pytest.raises(SystemExit, match="only Sean or the Overwatcher"):
        as_("s-maintainer", "work.freeze", why="mine")
    with pytest.raises(SystemExit, match="names why"):
        as_("s-overwatch", "work.freeze")
    frozen = as_("s-overwatch", "work.freeze", why="Sean: quality first until gap 17 steps 1 to 4 land")
    assert frozen["frozen"] and frozen["by"] == "overwatch" and bus.call("work.frozen")["why"].startswith("Sean")
    with pytest.raises(SystemExit, match="new features are frozen .* by overwatch: Sean: quality first"):
        as_("s-maintainer", "work.startable", id="k1")
    with pytest.raises(SystemExit, match="new features are frozen"):
        as_("s-maintainer", "work.running", id="k1", worker="w")
    assert as_("s-maintainer", "work.startable", id="k2")["id"] == "k2"
    # Sean (no identity) lifts it, and the item starts.
    assert bus.call("work.freeze", on=False)["frozen"] is False and bus.call("work.frozen") is None
    assert as_("s-maintainer", "work.startable", id="k1")["id"] == "k1"


def test_a_move_stays_inside_its_band_and_a_priority_change_goes_to_the_end_of_the_new_band(leads):
    for piece, priority in (("a", "bus"), ("b", "bus"), ("c", "web"), ("d", "other"), ("e", "other")):
        add(piece, priority)
    assert as_("s-maintainer", "work.move", id="k2", to=1)["position"] == 1
    assert order() == ["b", "a", "c", "d", "e"]
    with pytest.raises(SystemExit, match="holds positions 4 to 5"):
        as_("s-maintainer", "work.move", id="k4", to=1)
    as_("s-maintainer", "work.move", id="k5", priority="bus")
    assert order() == ["b", "a", "e", "c", "d"]
    as_("s-maintainer", "work.move", id="k5", priority="bus", to=1)
    assert order() == ["e", "b", "a", "c", "d"]


def test_only_its_lead_or_the_overwatcher_changes_an_item(leads):
    add("a")
    with pytest.raises(SystemExit, match="only it or the Overwatcher"):
        as_("s-coord-conv", "work.hold", id="k1", reason="mine now")
    with pytest.raises(SystemExit, match="only to your own queue"):
        as_("s-coord-conv", "work.add", effort="conv", piece="x", text="t", lead="maintainer")
    # Each lead reads its own queue by default.
    assert as_("s-coord-conv", "work.list") == [] and [i["id"] for i in as_("s-maintainer", "work.list")] == ["k1"]


def test_hold_start_and_land_move_an_item_through_its_states(leads):
    add("a", "bus")
    add("b", "bus")
    held = as_("s-maintainer", "work.hold", id="k1", reason="waiting on gap14")
    assert (held["state"], held["reason"]) == ("held", "waiting on gap14")
    with pytest.raises(SystemExit, match="clear its Hold first"):
        as_("s-maintainer", "work.startable", id="k1")
    with pytest.raises(SystemExit, match="names its reason"):
        as_("s-maintainer", "work.hold", id="k2")
    assert as_("s-maintainer", "work.hold", id="k1", clear=True)["state"] == "queued"
    running = as_("s-maintainer", "work.running", id="k1", worker="bus-repair-a")
    assert (running["state"], running["worker"]) == ("running", "bus-repair-a")
    as_("s-maintainer", "work.note", id="k1", text="tests flaky on main")
    with pytest.raises(SystemExit, match="only a Landing"):
        as_("s-maintainer", "work.landed", worker="bus-repair-a")
    assert bus.call("work.landed", worker="bus-repair-a", commits=["abc fix"]) == {"landed": ["k1"]}
    assert order() == ["b"]
    [landed] = [i for i in bus.call("work.list", lead="maintainer", all=True) if i["id"] == "k1"]
    assert landed["state"] == "landed" and landed["commits"] == ["abc fix"] and landed["notes"][0]["text"] == "tests flaky on main"


def test_work_start_spawns_the_items_text_as_its_task_in_one_call(leads, monkeypatch, capsys):
    Effort.open_maintenance("bus-repair")
    as_("s-maintainer", "work.add", effort="bus-repair", piece="Planned restart", text="Piece text, word for word.", priority="bus")
    spawned = []
    monkeypatch.setattr(cli, "spawn", lambda effort, name, role, repo, task="", worktree=None, **kw:
                        spawned.append((effort.token, name, role, repo, task, worktree)) or {"spawned": name})
    monkeypatch.setenv("COORD_AGENT_TOKEN", identity.launch("maintainer", "maintainer", "", "overwatch")["token"])
    identity.claim("maintainer", "s-maintainer-2")
    sys.argv = ["coord", "work", "start", "k1"]
    cli.main()
    started = json.loads(capsys.readouterr().out)
    assert spawned == [("maintenance:bus-repair", "bus-repair-planned-restart", "maintenance", str(cli.ROOT),
                        "Piece text, word for word.", "maint/bus-repair-planned-restart")]
    assert started["item"] == "k1" and started["state"] == "running"
    assert bus.call("work.list", lead="maintainer")[0]["worker"] == "bus-repair-planned-restart"
    # A running item never starts a second worker, and nothing is spawned for it.
    sys.argv = ["coord", "work", "start", "k1"]
    with pytest.raises(SystemExit, match="only a queued item starts"):
        cli.main()
    assert len(spawned) == 1



def test_work_start_carries_the_items_notes_into_its_task_with_their_times(leads, monkeypatch, capsys):
    Effort.open_maintenance("bus-repair")
    as_("s-maintainer", "work.add", effort="bus-repair", piece="queue", text="Build the queue.", priority="bus", note="routed by plan")
    noted = as_("s-maintainer", "work.note", id="k1", text="also add worker_diff file")
    tasks = []
    monkeypatch.setattr(cli, "spawn", lambda effort, name, role, repo, task="", worktree=None, **kw:
                        tasks.append(task) or {"spawned": name})
    sys.argv = ["coord", "work", "start", "k1"]
    cli.main()
    first, second = noted["notes"]
    assert tasks == [f"Build the queue.\n\nNotes on this piece, oldest first:\n"
                     f"- {first['at']} (maintainer): routed by plan\n- {second['at']} (maintainer): also add worker_diff file"]

def test_a_maintenance_page_shows_its_queued_items_in_order(leads, monkeypatch):
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [], "workspaces": [], "tabs": []})
    Effort.open_maintenance("bus-repair")
    add("queue", "bus")
    add("gap14", "bus", effort="architect-meetings")
    add("restart-quiet")
    as_("s-maintainer", "work.hold", id="k3", reason="bus first")
    page = next(e for e in web.overview() if e["slug"] == "bus-repair")
    assert [i["piece"] for i in page["work"]] == ["queue", "restart-quiet"]
    html = web._effort_view(page, "csrf")
    assert "Work Queue (2)" in html and "1. queue" in html and "3. restart-quiet" in html and "Held: bus first" in html
    assert html.index("1. queue") < html.index("3. restart-quiet")
    assert "frozen" not in html.lower()
    bus.call("work.freeze", why="Sean: quality first")
    as_("s-maintainer", "work.hold", id="k3", clear=True)
    page = next(e for e in web.overview() if e["slug"] == "bus-repair")
    html = web._effort_view(page, "csrf")
    assert "New features frozen since" in html and "Sean: quality first" in html and "Frozen: waits for the freeze to lift" in html


def test_an_item_that_ends_without_a_land_is_closed_with_why(leads):
    add("flaky-state-test", "bus")
    as_("s-maintainer", "work.running", id="k1", worker="bus-repair-flaky-state-test")
    assert [i["id"] for i in bus.call("work.of", worker="bus-repair-flaky-state-test")] == ["k1"]
    with pytest.raises(SystemExit, match="names why"):
        as_("s-maintainer", "work.close", id="k1", note=" ")
    with pytest.raises(SystemExit, match="only it or the Overwatcher"):
        as_("s-coord-conv", "work.close", id="k1", note="not mine")
    closed = as_("s-maintainer", "work.close", id="k1", note="found nothing to fix")
    assert (closed["state"], closed["why"], closed["worker"]) == ("closed", "found nothing to fix", "bus-repair-flaky-state-test")
    assert closed["notes"][-1]["text"] == "closed: found nothing to fix" and order() == [] and bus.call("work.of", worker="bus-repair-flaky-state-test") == []
    for op, args in (("work.close", {"note": "again"}), ("work.hold", {"reason": "x"}), ("work.move", {"priority": "web"})):
        with pytest.raises(SystemExit, match="k1 is closed"):
            as_("s-maintainer", op, id="k1", **args)
    # A closed item is no longer open, so the same piece may be queued again.
    assert add("flaky-state-test", "bus")["id"] == "k2"


def test_a_failed_work_start_leaves_the_item_queued_with_why(leads, monkeypatch, capsys):
    Effort.open_maintenance("bus-repair")
    as_("s-maintainer", "work.add", effort="bus-repair", piece="land-async", text="Build it.", priority="bus")

    def failed(*a, **k):
        raise SystemExit("error: bus-repair-land-async did not start: pane w44:p1 was not at its shell prompt. It is failed and its slot is free")

    monkeypatch.setattr(cli, "spawn", failed)
    sys.argv = ["coord", "work", "start", "k1"]
    with pytest.raises(SystemExit, match="did not start"):
        cli.main()
    [item] = bus.call("work.list", lead="maintainer")
    assert item["state"] == "queued" and item["notes"][-1]["text"].startswith("start failed: error: bus-repair-land-async did not start")


def test_a_note_is_corrected_by_its_number_keeping_what_it_said(leads):
    Effort.open_maintenance("bus-repair")
    as_("s-maintainer", "work.add", effort="bus-repair", piece="queue", text="Build the queue.", priority="bus")
    as_("s-maintainer", "work.note", id="k1", text="s e r v e r - s t a t u s")
    fixed = as_("s-maintainer", "work.note", id="k1", text="server-status landed", replaces=1)
    assert len(fixed["notes"]) == 1
    note = fixed["notes"][0]
    assert note["text"] == "server-status landed" and note["was"] == "s e r v e r - s t a t u s" and note["fixed_by"] == "maintainer"
    with pytest.raises(bus.Refused, match="k1 has no note 2: it has 1"):
        as_("s-maintainer", "work.note", id="k1", text="x", replaces=2)


def test_a_default_worker_name_too_long_for_herdr_is_shortened_and_add_warns(leads, monkeypatch, capsys):
    added = as_("s-maintainer", "work.add", effort="bus-repair", piece="restart-waits-for-land", text="Build it.", priority="bus")
    assert "bus-repair-restart-waits-for-land is 33 characters, over Herdr's 32" in added["warning"]
    assert "warning" not in add("short")
    names = []
    monkeypatch.setattr(cli, "spawn", lambda effort, name, *a, **kw: names.append(name) or {"spawned": name})
    sys.argv = ["coord", "work", "start", "k1"]
    cli.main()
    [name] = names
    assert len(name) <= 32 and name.startswith("bus-repair-restart-waits-") and name in added["warning"]
    assert name == workqueue.worker_name("maintenance:bus-repair", "restart-waits-for-land")


def test_work_start_name_overrides_the_default(leads, monkeypatch, capsys):
    add("queue", "bus")
    names = []
    monkeypatch.setattr(cli, "spawn", lambda effort, name, *a, **kw: names.append(name) or {"spawned": name})
    sys.argv = ["coord", "work", "start", "k1", "--name", "br-queue"]
    cli.main()
    assert names == ["br-queue"]
