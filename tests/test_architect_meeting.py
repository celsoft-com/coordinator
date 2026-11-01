import pytest

from coordinator import architect, architect_queue, bus, committer, ending, wake, web
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, Effort
from test_architect_agent import git
from test_architect_page import architect_page
from test_architect_queue import architect_left, architect_runs, planner_says, started  # noqa: F401
from test_core import dirs  # noqa: F401
from test_harness import page  # noqa: F401
from test_routing import team
from test_web import pair, request, site  # noqa: F401

# Taken before any fixture replaces it.
REAL_START = architect.start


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


def test_the_overwatcher_opens_a_meeting_for_sean_with_the_buttons_code(page, started, tmp_path, monkeypatch, capsys):  # noqa: F811
    import argparse
    import json
    from coordinator import busserver, cli, identity
    repo(tmp_path)
    team()
    overwatch = {"id": "overwatch", "role": "overwatch"}
    with pytest.raises(bus.Refused, match="only Sean's Start meeting button or the Overwatcher"):
        architect.meet_tool({"id": "maintainer", "role": "maintainer"})
    auth = (identity.launch("overwatch", "overwatch", "", None)["token"], None)
    assert bus.call("architect.meeting", auth=auth)["meeting"] == "start" and bus.call("architect.met", auth=auth)
    # The tool runs meet in the web server, so its background start outlives the call.
    ran, meet = [], architect.meet
    monkeypatch.setattr(architect, "meet", lambda interrupt=False, root=None, wait=False: ran.append((interrupt, wait)) or {"meeting": "starting"})
    assert architect.meet_tool(overwatch, interrupt=True) == {"meeting": "starting"} and ran == [(True, False)]
    assert "architect_meet" in busserver.LOCAL
    # The command waits for the start, since its process exits right after.
    cli.cmd_architect_meet(argparse.Namespace(interrupt=False))
    assert ran[-1] == (False, True) and json.loads(capsys.readouterr().out) == {"meeting": "starting"}
    monkeypatch.setattr(architect, "meet", meet)
    monkeypatch.setattr(architect, "start", lambda task, remote_control=True: started.append(task) or {"architect": "started", "pane": "w1:p9"})
    assert architect.meet(wait=True) == {"meeting": "starting"} and started[-1].startswith("Meeting with Sean")
    # No start is ever a meeting by accident: a Task is required.
    with pytest.raises(ValueError, match="starts with its Task"):
        REAL_START("  ")


def repo(tmp_path):
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    git(tmp_path, "add", "DESIGN.md")
    git(tmp_path, "commit", "-q", "-m", "design")


def test_interrupting_ends_the_review_sets_aside_unsaved_edits_and_starts_a_fresh_meeting(page, started, tmp_path, monkeypatch):  # noqa: F811
    repo(tmp_path)
    monkeypatch.setattr(committer, "ROOT", tmp_path)
    item = in_review(started)
    (tmp_path / "DESIGN.md").write_text("# Design\n\nHalf a thought.\n")
    ended = []
    monkeypatch.setattr(ending, "end", lambda pane, agent, to, why, **k: ended.append((pane, agent, to, k)) or architect_left())
    monkeypatch.setattr(architect, "background", lambda fn, *args: fn(*args))
    assert architect.meet() == {"meeting": "review", "review": bus.call("architect.queue")["running"]}
    assert architect.meet(interrupt=True) == {"meeting": "starting", "interrupted": item["id"]}
    assert ended == [("w1:p7", ARCHITECT_AGENT, "stopped", {"interrupt": True})]
    assert (tmp_path / "DESIGN.md").read_text() == "# Design\n"
    [kept] = (Effort.architect().dir / "set-aside").iterdir()
    assert "+Half a thought." in kept.read_text()
    assert started[-1].startswith("Meeting with Sean") and str(kept) in started[-1]
    events = [e["event"] for e in Effort.architect().journal(10)]
    assert "review-interrupted" in events and "design-set-aside" in events and "meeting-started" in events
    assert bus.call("architect.queue")["mode"] == "meeting" and [i["id"] for i in bus.call("architect.queue")["waiting"]] == [item["id"]]


def test_a_failed_meeting_start_is_logged_and_frees_the_queue(dirs, tmp_path, monkeypatch):  # noqa: F811
    repo(tmp_path)
    team()
    monkeypatch.setattr(architect, "background", lambda fn, *args: fn(*args))
    monkeypatch.setattr(architect, "start", lambda task, remote_control=True: (_ for _ in ()).throw(bus.Refused("the Soft Limit holds new starts")))
    assert architect.meet() == {"meeting": "starting"}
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


ME = {"id": ARCHITECT_AGENT, "role": "architect"}


@pytest.fixture
def outbox(monkeypatch):
    from coordinator import outbox
    typed = []
    monkeypatch.setattr(outbox, "queue", lambda pane, text: typed.append((pane, text)))
    return typed


def test_a_review_becomes_a_meeting_in_the_same_session_and_slot(page, started, outbox):  # noqa: F811
    item = in_review(started)
    got = architect.call_meeting(ME, "Should the bus own the Outbox?")
    assert got["meeting"] == item["id"] and got["typed"] == "/remote-control architect" and "PushNotification" in got["next"]
    assert outbox == [("w1:p7", "/remote-control architect")]
    q = bus.call("architect.queue")
    assert q["mode"] == "meeting" and q["running"]["id"] == item["id"] and q["running"]["meeting"]["issue"] == "Should the bus own the Outbox?"
    # Still one Architect: the queue takes nothing, the button shows the meeting is on, and the quiet-meeting job applies.
    assert architect_queue.step() is None and len(started) == 1
    assert bus.call("architect.meeting") == {"meeting": "on"} and not architect.reviewing()
    page_ = Effort.architect()
    decision = page_.pending[got["decision"]]
    assert decision["about"] == "Architecture meeting" and "Should the bus own the Outbox?" in decision["context"]
    assert "Plan reaper for planner-reaper" in decision["context"] and decision["agent"] == ARCHITECT_AGENT
    assert "met an architecture-level issue it cannot settle alone: Should the bus own the Outbox?" in decision["background"]
    [called] = [e for e in page_.journal(10) if e["event"] == "meeting-called"]
    assert called["decision"] == got["decision"] and called["item"] == item["id"]
    html = web._effort_view(architect_page(), "csrf")
    assert "Asked Sean for a meeting during the review of Plan reaper for planner-reaper" in html and 'action="/architect/meeting"' not in html
    with pytest.raises(bus.Refused, match="already in a meeting"):
        architect.call_meeting(ME, "again")
    # Sean never joined: the Session ends, the item is done, and the Decision stays open for him.
    architect_left()
    architect_queue.step()
    assert bus.call("architect.queue")["mode"] == "off" and got["decision"] in Effort.architect().pending


def test_remote_control_is_typed_only_when_the_launch_check_did_not_find_it_on(page, started, outbox):  # noqa: F811
    in_review(started)
    bus.write(["agents", ARCHITECT_AGENT, "launch"], {"remote_control": ARCHITECT_AGENT})
    assert "typed" not in architect.call_meeting(ME, "One queue or two?") and outbox == []


def test_a_done_architect_page_reports_working_before_the_decision_is_posted(page, started, outbox):  # noqa: F811
    in_review(started)
    Effort.architect().report("done", "Reviewed", [], [])
    got = architect.call_meeting(ME, "Where does the Outbox live?")
    [report] = Effort.architect().reports(1)
    assert report["state"] == "working" and "Where does the Outbox live?" in report["summary"] and got["decision"] in Effort.architect().pending


def test_only_the_architect_in_a_running_review_calls_a_meeting(page, started, outbox):  # noqa: F811
    team()
    with pytest.raises(bus.Refused, match="only the Architect"):
        architect.call_meeting({"id": "maintainer", "role": "maintainer"}, "issue")
    with pytest.raises(bus.Refused, match="only a running review"):
        architect.call_meeting(ME, "issue")
    architect_runs()
    with pytest.raises(bus.Refused, match="already in a meeting"):
        architect.call_meeting(ME, "issue")
    with pytest.raises(bus.Refused, match="only the architect_call_meeting tool"):
        from coordinator import identity
        token = identity.launch("maintainer", "maintainer", bus.call("agent.get", id="maintainer")["effort"], "overwatch")["token"]
        bus.call("architect.call_meeting", issue="x", auth=(token, None))
    assert outbox == [] and Effort.architect().pending == {}


def test_the_call_meeting_tool_is_on_the_bus_for_the_architect():
    from coordinator import busserver
    assert busserver.LOCAL["architect_call_meeting"][2] is architect.call_meeting
    assert busserver.LOCAL["architect_call_meeting"][1]["required"] == ["issue"]


def test_session_control_in_the_outbox_waits_for_the_turn_to_end(monkeypatch, tmp_path):
    from coordinator import agents, herdr, outbox
    status = {"now": "working"}
    typed = []
    monkeypatch.setattr(agents, "status", lambda pane: status["now"])
    monkeypatch.setattr(agents, "at_prompt", lambda pane: True)
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: typed.append(text))
    monkeypatch.setattr(herdr, "agents", lambda: [{"pane_id": "w1:p7"}])
    outbox.queue("w1:p7", "/remote-control architect")
    assert outbox.step() == {} and typed == []
    status["now"] = "idle"
    assert outbox.step() == {"w1:p7": ["/remote-control architect"]}
