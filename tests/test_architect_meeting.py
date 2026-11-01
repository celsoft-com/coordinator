import pytest

from coordinator import architect, architect_queue, bus, ending, wake, web
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, Effort
from test_architect_agent import git
from test_architect_page import architect_page
from test_architect_queue import architect_left, architect_runs, planner_says, started  # noqa: F401
from test_core import dirs  # noqa: F401
from test_harness import page  # noqa: F401
from test_routing import team
from test_web import pair, request, site  # noqa: F401


def in_review(started):  # noqa: F811
    team()
    architect_runs()
    bus.write(["agents", ARCHITECT_AGENT, "pane"], "w1:p7")
    architect_left()
    planner_says()
    return architect_queue.step()


def test_a_planners_messages_wait_with_its_review_unseen_and_unwoken_until_it_runs(page, started):  # noqa: F811
    team()
    architect_runs()
    bus.write(["agents", ARCHITECT_AGENT, "pane"], "w1:p7")
    planner_says()
    # In a meeting: the review waits, and so does what its Planner sent.
    assert bus.call("inbox", id=ARCHITECT_AGENT) == []
    assert ARCHITECT_AGENT not in [d["agent"] for d in bus.call("wake.plan", now=0)["due"]]
    architect_left()
    architect_queue.step()
    assert [m["text"] for m in bus.call("inbox", id=ARCHITECT_AGENT)] == ["Please judge my Plan"]


def test_a_planner_reaches_the_architect_queue_before_any_architect_ever_ran():
    team()
    assert bus.call("agent.get", id=ARCHITECT_AGENT) is None
    planner_says()
    [item] = bus.call("architect.queue")["waiting"]
    assert item["plan"] == "reaper" and bus.read(["inbox", ARCHITECT_AGENT])[0]["review"] == item["id"]


def test_a_meeting_starts_when_the_slot_is_free_and_the_queue_waits_for_it(started):  # noqa: F811
    team()
    planner_says()
    assert bus.call("architect.meeting") == {"meeting": "start"}
    assert bus.call("architect.queue")["mode"] == "starting"
    # A second press, and the queue, both wait for the meeting on its way.
    assert bus.call("architect.meeting") == {"meeting": "starting"} and architect_queue.step() is None and started == []
    bus.call("architect.met")
    architect_runs()
    assert bus.call("architect.queue")["mode"] == "meeting" and bus.call("architect.meeting") == {"meeting": "on"}


def test_a_meeting_offers_to_interrupt_a_running_review_which_waits_again_with_its_messages_new(page, started):  # noqa: F811
    item = in_review(started)
    assert bus.call("inbox", id=ARCHITECT_AGENT)[0]["text"] == "Please judge my Plan"
    offer = bus.call("architect.meeting")
    assert offer["meeting"] == "review" and offer["review"]["id"] == item["id"]
    assert bus.call("architect.queue")["mode"] == "review"
    got = bus.call("architect.meeting", interrupt=True)
    assert got == {"meeting": "start", "interrupted": item["id"], "pane": "w1:p7"}
    [back] = bus.call("architect.queue")["waiting"]
    assert back["id"] == item["id"] and "interrupted for a meeting" in back["why"]
    # The review runs again from nothing, so its messages are new to it, and held until it does.
    assert not bus.read(["inbox", ARCHITECT_AGENT])[0].get("read") and bus.call("inbox", id=ARCHITECT_AGENT) == []


def test_only_the_web_page_starts_a_meeting_and_never_while_paused():
    team()
    token = bus.call("agent.get", id="maintainer")
    from coordinator import identity
    auth = (identity.launch("maintainer", "maintainer", token["effort"], "overwatch")["token"], None)
    for name in ("architect.meeting", "architect.met"):
        with pytest.raises(bus.Refused, match="only Sean's Web Page"):
            bus.call(name, auth=auth)
    bus.call("pause")
    with pytest.raises(bus.Refused, match="Sean has paused the whole system"):
        bus.call("architect.meeting")


def repo(tmp_path):
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    git(tmp_path, "add", "DESIGN.md")
    git(tmp_path, "commit", "-q", "-m", "design")


def test_interrupting_ends_the_review_sets_aside_unsaved_edits_and_starts_a_fresh_meeting(page, started, tmp_path, monkeypatch):  # noqa: F811
    repo(tmp_path)
    item = in_review(started)
    (tmp_path / "DESIGN.md").write_text("# Design\n\nHalf a thought.\n")
    ended = []
    monkeypatch.setattr(ending, "end", lambda pane, agent, to, why, **k: ended.append((pane, agent, to, k)) or architect_left())
    monkeypatch.setattr(architect, "background", lambda fn, *args: fn(*args))
    assert architect.meet(root=tmp_path) == {"meeting": "review", "review": bus.call("architect.queue")["running"]}
    assert architect.meet(interrupt=True, root=tmp_path) == {"meeting": "starting", "interrupted": item["id"]}
    assert ended == [("w1:p7", ARCHITECT_AGENT, "stopped", {"interrupt": True})]
    assert (tmp_path / "DESIGN.md").read_text() == "# Design\n"
    [kept] = (Effort.architect().dir / "set-aside").iterdir()
    assert "+Half a thought." in kept.read_text()
    assert started[-1].startswith("Meeting with Sean") and str(kept) in started[-1]
    events = [e["event"] for e in Effort.architect().journal(10)]
    assert "review-interrupted" in events and "meeting-started" in events
    assert bus.call("architect.queue")["mode"] == "meeting" and [i["id"] for i in bus.call("architect.queue")["waiting"]] == [item["id"]]


def test_a_failed_meeting_start_is_logged_and_frees_the_queue(dirs, tmp_path, monkeypatch):  # noqa: F811
    repo(tmp_path)
    team()
    monkeypatch.setattr(architect, "background", lambda fn, *args: fn(*args))
    monkeypatch.setattr(architect, "start", lambda task="": (_ for _ in ()).throw(bus.Refused("the Soft Limit holds new starts")))
    assert architect.meet(root=tmp_path) == {"meeting": "starting"}
    assert bus.call("architect.queue")["mode"] == "off"
    [failed] = [e for e in Effort.architect().journal(10) if e["event"] == "meeting-failed"]
    assert "Soft Limit" in failed["error"]


def test_the_button_starts_offers_to_interrupt_or_is_gone_while_a_meeting_is_on(page, started):  # noqa: F811
    team()
    html = web._effort_view(architect_page(), "csrf")
    assert 'action="/architect/meeting"' in html and ">Start meeting<" in html and 'name="interrupt"' not in html
    architect_runs()
    html = web._effort_view(architect_page(), "csrf")
    assert 'action="/architect/meeting"' not in html and "open architect in the Claude app" in html
    planner_says()
    architect_left()
    architect_queue.step()
    html = web._effort_view(architect_page(), "csrf")
    assert ">Interrupt the review and start a meeting<" in html and 'name="interrupt" value="1"' in html


def test_the_page_posts_the_meeting_through_the_web_server(site, monkeypatch):  # noqa: F811
    port, _ = site
    asked = []
    monkeypatch.setattr(architect, "meet", lambda interrupt=False: asked.append(interrupt) or {"meeting": "starting"})
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    csrf = body.split('name="csrf" value="')[1].split('"')[0]
    status, headers, _ = request(port, "POST", "/architect/meeting", {"csrf": csrf, "interrupt": "1"}, cookie=cookie)
    assert status == 303 and headers["Location"] == "/#b-a-architect" and asked == [True]
    assert request(port, "POST", "/architect/meeting", {"csrf": "bad"}, cookie=cookie)[0] == 403
    monkeypatch.setattr(architect, "meet", lambda interrupt=False: (_ for _ in ()).throw(bus.Refused("no meeting starts: Sean has paused the whole system")))
    status, _, text = request(port, "POST", "/architect/meeting", {"csrf": csrf}, cookie=cookie)
    assert status == 409 and "paused" in text
