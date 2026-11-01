import pytest

from coordinator import architect, architect_queue, bus, identity, jobs, web
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN
from test_architect_page import architect_page
from test_core import dirs  # noqa: F401
from test_harness import page  # noqa: F401
from test_routing import team


def planner_says(text="Please judge my Plan", planner="planner-reaper"):
    token = bus.call("agent.get", id=planner)
    return bus.call("send", to=ARCHITECT_AGENT, text=text, auth=(identity.launch(planner, "planner", token["effort"], "overwatch")["token"], None))


def architect_left(to="stopped"):
    for state in ("stopping", to) if to == "stopped" else (to,):
        bus.call("agent.state", id=ARCHITECT_AGENT, to=state, why="done")


def architect_runs(session="s-arch"):
    identity.launch(ARCHITECT_AGENT, "architect", ARCHITECT_TOKEN, "overwatch")
    identity.claim(ARCHITECT_AGENT, session)


class Starts(list):
    """Each fresh Architect's Task, with whether it started with Remote Control in remotes."""
    def __init__(self):
        super().__init__()
        self.remotes = []


@pytest.fixture
def started(monkeypatch):
    calls = Starts()

    def start(task="", remote_control=True):
        calls.append(task)
        calls.remotes.append(remote_control)
        architect_runs(f"s-{len(calls)}")
        return {"architect": "started", "pane": "w1:p9", "session": f"s-{len(calls)}", "remote_control": ARCHITECT_AGENT}

    monkeypatch.setattr(architect, "start", start)
    return calls


def test_a_planners_message_queues_one_review_of_its_plan_even_while_the_architect_is_stopped():
    team()
    architect_runs()
    architect_left()
    planner_says()
    planner_says("one more thing")
    [item] = bus.call("architect.queue")["waiting"]
    assert item["kind"] == "plan" and item["plan"] == "reaper" and item["planner"] == "planner-reaper"
    box = bus.read(["inbox", ARCHITECT_AGENT])
    assert [m["text"] for m in box] == ["Please judge my Plan", "one more thing"] and {m["review"] for m in box} == {item["id"]}


def maintainer_says(text="thanks"):
    return bus.call("send", to=ARCHITECT_AGENT, text=text, auth=(identity.launch("maintainer", "maintainer", "", "overwatch")["token"], None))


def maintainer_asks(text="a design question"):
    return bus.call("architect.ask", text=text, auth=(identity.launch("maintainer", "maintainer", "", "overwatch")["token"], None))


def overwatcher():
    return (identity.launch("overwatch", "overwatch", "", None)["token"], None)


def test_every_agents_question_queues_work_one_item_per_sender_and_never_reaches_a_meeting():
    team()
    architect_runs()
    maintainer_asks()
    maintainer_says("and another")
    bus.call("architect.ask", text="look at gap 7", auth=overwatcher())
    q = bus.call("architect.queue")
    assert q["mode"] == "meeting" and [(i["kind"], i["sender"]) for i in q["waiting"]] == [("message", "maintainer"), ("message", "overwatch")]
    # A plain send from an agent whose question already waits joins it; nothing is filed.
    assert q["filed"] == [] and len(bus.read(["inbox", ARCHITECT_AGENT])) == 3
    # The meeting with Sean reads none of it and is woken for none of it.
    assert bus.call("inbox", id=ARCHITECT_AGENT) == []
    assert ARCHITECT_AGENT not in [d["agent"] for d in bus.call("wake.plan", now=0)["due"]]


def test_only_sean_its_brief_and_its_own_decisions_reach_a_meeting():
    team()
    architect_runs()
    bus.call("send", to=ARCHITECT_AGENT, text="WEB>ARCHITECT: q1: yes", sean=True)
    bus.call("publish", type="brief", agent=ARCHITECT_AGENT, text="your Task")
    bus.call("publish", type="decision", agent=ARCHITECT_AGENT, text="q2 answered")
    assert [m["text"] for m in bus.call("inbox", id=ARCHITECT_AGENT)] == ["WEB>ARCHITECT: q1: yes", "your Task", "q2 answered"]
    assert bus.call("architect.queue")["waiting"] == []


def test_a_reply_to_the_running_architect_joins_its_run(started):
    team()
    architect_runs()
    architect_left()
    planner_says()
    architect_queue.step()
    bus.get().call("send", auth=(None, "s-1"), to="maintainer", text="what does the Outbox drop?")
    maintainer_says("entries for a Session that left")
    q = bus.call("architect.queue")
    assert q["waiting"] == [] and q["running"]["asked"] == ["maintainer"]
    assert [m["text"] for m in bus.call("inbox", id=ARCHITECT_AGENT)][-1] == "entries for a Session that left"
    # Anyone it did not ask waits for a run of their own when they ask, and is filed when they only send.
    bus.call("architect.ask", text="from a terminal")
    bus.call("send", to=ARCHITECT_AGENT, text="fyi", auth=overwatcher())
    q = bus.call("architect.queue")
    assert [(i["kind"], i["sender"]) for i in q["waiting"]] == [("message", "system")] and [i["sender"] for i in q["filed"]] == ["overwatch"]


def test_queue_runs_start_without_remote_control_and_say_no_one_reads_the_chat(started):
    team()
    architect_runs()
    architect_left()
    maintainer_asks()
    item = architect_queue.step()
    assert item["kind"] == "message" and started.remotes == [False]
    assert started[0].startswith("Messages (w1) from maintainer.") and "Remote Control is off" in started[0]
    assert architect_queue.describe(item) == "Messages from maintainer"


def test_a_plain_send_is_filed_starts_nothing_and_is_never_read_or_woken(started):
    team()
    architect_runs()
    architect_left()
    maintainer_says("thanks, landed")
    bus.call("send", to=ARCHITECT_AGENT, text="receipt", auth=overwatcher())
    bus.call("instruct", to=ARCHITECT_AGENT, text="noted", auth=overwatcher())
    q = bus.call("architect.queue")
    assert q["waiting"] == [] and [(i["sender"], i["state"]) for i in q["filed"]] == [("maintainer", "filed"), ("overwatch", "filed")]
    assert architect_queue.describe(q["filed"][0]) == "Filed from maintainer"
    assert architect_queue.step() is None and started == []
    assert bus.call("inbox", id=ARCHITECT_AGENT) == []
    assert ARCHITECT_AGENT not in [d["agent"] for d in bus.call("wake.plan", now=0)["due"]]


def test_filed_messages_ride_with_the_next_real_run(started):
    team()
    architect_runs()
    architect_left()
    maintainer_says("thanks, landed")
    planner_says()
    item = architect_queue.step()
    assert item["kind"] == "plan" and item["rides"] == [{"id": "w1", "sender": "maintainer"}]
    assert "Filed messages ride with this run (maintainer)" in started[0]
    q = bus.call("architect.queue")
    assert q["filed"] == [] and q["running"]["id"] == item["id"]
    assert [m["text"] for m in bus.call("inbox", id=ARCHITECT_AGENT)] == ["thanks, landed", "Please judge my Plan"]
    # Filed again later, it rides with the next run, not this one.
    architect_left()
    maintainer_says("one more receipt")
    assert [i["sender"] for i in bus.call("architect.queue")["filed"]] == ["maintainer"]


def test_send_refuses_a_question_so_only_architect_ask_starts_a_run():
    team()
    with pytest.raises(bus.Refused, match="architect_ask"):
        bus.call("send", to=ARCHITECT_AGENT, text="q", kind="question")


def test_architect_ask_is_an_mcp_tool():
    from coordinator import busserver
    assert "architect.ask" in busserver.TOOLS and busserver.TOOLS["architect.ask"][1]["required"] == ["text"]


def test_the_overwatcher_drops_waiting_or_filed_work_and_the_architect_never_sees_it(started):
    team()
    architect_runs()
    architect_left()
    bus.call("architect.ask", text="still relevant?", expect=600, auth=(identity.launch("maintainer", "maintainer", "", "overwatch")["token"], None))
    bus.call("send", to=ARCHITECT_AGENT, text="receipt", auth=overwatcher())
    q = bus.call("architect.queue")
    asked, filed = q["waiting"][0]["id"], q["filed"][0]["id"]
    with pytest.raises(bus.Refused, match="only the Overwatcher"):
        bus.call("architect.queue_drop", id=asked, why="x", auth=(identity.launch("maintainer", "maintainer", "", "overwatch")["token"], None))
    done = bus.call("architect.queue_drop", id=asked, why="answered in a meeting", auth=overwatcher())
    assert done == {"dropped": asked, "item": "Messages from maintainer", "messages": 1, "told": ["maintainer"]}
    bus.call("architect.queue_drop", id=filed, why="only a receipt", auth=overwatcher())
    q = bus.call("architect.queue")
    assert q["waiting"] == [] and q["filed"] == []
    assert architect_queue.step() is None and started == []
    # Its messages are never read by an Architect or woken for, and the asker no longer waits for a reply.
    assert bus.call("inbox", id=ARCHITECT_AGENT) == []
    assert ARCHITECT_AGENT not in [d["agent"] for d in bus.call("wake.plan", now=0)["due"]]
    assert all(not e["open"] for e in bus.read(["expected"]).values())
    told = [m for m in bus.read(["inbox", "maintainer"]) if "dropped your work" in m["text"]]
    assert len(told) == 1 and "answered in a meeting" in told[0]["text"]
    journal = [e for e in bus.read(["architect", "journal"]) if e["event"] == "queue-dropped"]
    assert [(e["id"], e["by"], e["why"]) for e in journal] == [(asked, "overwatch", "answered in a meeting"), (filed, "overwatch", "only a receipt")]
    from coordinator import activity
    assert activity.LINES["queue-dropped"](journal[0]) == f"overwatch dropped Messages from maintainer ({asked}) from the Architect Queue: answered in a meeting"


def test_a_running_item_debt_or_unknown_id_is_never_dropped(started):
    team()
    architect_runs()
    architect_left()
    planner_says()
    item = architect_queue.step()
    with pytest.raises(bus.Refused, match="running"):
        bus.call("architect.queue_drop", id=item["id"], why="x", auth=overwatcher())
    with pytest.raises(bus.Refused, match="diagram_clear"):
        bus.call("architect.queue_drop", id="debt", why="x", auth=overwatcher())
    with pytest.raises(bus.Refused, match="no Architect Queue item w99"):
        bus.call("architect.queue_drop", id="w99", why="x", auth=overwatcher())
    assert bus.call("architect.queue")["running"]["id"] == item["id"]


def test_architect_queue_drop_is_an_mcp_tool():
    from coordinator import busserver
    assert busserver.TOOLS["architect.queue_drop"][1]["required"] == ["id", "why"]


def test_a_landing_notice_reaches_only_a_running_review():
    team()
    architect_runs()
    bus.call("publish", type="files", files=["roles/architect.md"], commits=["abc fix"])
    assert bus.call("inbox", id=ARCHITECT_AGENT) == [] and bus.call("architect.queue")["waiting"] == []


def test_remote_control_is_never_queued_for_a_queue_run(started):
    team()
    architect_runs()
    architect_left()
    planner_says()
    architect_queue.step()
    bus.write(["agents", ARCHITECT_AGENT, "pane"], "w1:p7")
    with pytest.raises(bus.Refused, match="never opened to Sean"):
        bus.call("outbox.add", pane="w1:p7", text="/remote-control architect")
    assert bus.call("outbox.add", pane="w1:p7", text="/model opus")["text"] == "/model opus"
    # Once the review is made a meeting (architect_call_meeting), Remote Control may be turned on.
    bus.call("architect.call_meeting", issue="the bus owns too much", panes=["w1:p7"])
    assert bus.call("outbox.add", pane="w1:p7", text="/remote-control architect")["text"] == "/remote-control architect"


def test_a_restart_puts_the_running_item_back_for_a_fresh_architect(started):
    team()
    architect_runs()
    architect_left()
    planner_says()
    architect_queue.step()
    assert bus.call("architect.requeue", why="the system restarted")["requeued"] == "w1"
    [item] = bus.call("architect.queue")["waiting"]
    assert item["id"] == "w1" and item["why"] == "the system restarted" and "asked" not in item


def test_the_job_starts_one_fresh_architect_per_item_and_the_next_once_it_ends(started):
    team()
    architect_runs()
    architect_left()
    planner_says()
    bus.call("agent.launch", id="planner-other", role="planner", effort="plan:other", lead="overwatch")
    planner_says(planner="planner-other")
    item = architect_queue.step()
    assert item["plan"] == "reaper" and item["session"] == "s-1"
    assert "Plan review (w1): judge Plan reaper" in started[0] and "planner-reaper" in started[0]
    q = bus.call("architect.queue")
    assert q["mode"] == "review" and q["running"]["id"] == "w1" and [i["plan"] for i in q["waiting"]] == ["other"]
    # The Slot is held by the review, so nothing else starts.
    assert architect_queue.step() is None and len(started) == 1
    architect_left()
    assert architect_queue.step()["plan"] == "other" and len(started) == 2


def test_a_meeting_holds_the_slot_so_queued_work_waits():
    team()
    architect_runs()
    planner_says()
    q = bus.call("architect.queue")
    assert q["mode"] == "meeting" and q["running"] is None and len(q["waiting"]) == 1
    assert bus.call("architect.next") is None


def test_an_architect_out_of_its_lifecycle_whose_claude_still_runs_holds_the_slot():
    team()
    identity.launch(ARCHITECT_AGENT, "architect", ARCHITECT_TOKEN, "overwatch", pane="w1:p1")
    identity.claim(ARCHITECT_AGENT, "s-arch")
    architect_left("exited")
    planner_says()
    assert bus.call("architect.next", panes=["w1:p1"]) is None
    assert bus.call("architect.next")["plan"] == "reaper"


def test_diagram_debt_is_one_item_run_once(started):
    team()
    bus.call("publish", type="files", files=["src/coordinator/bus.py"], commits=["abc fix"])
    bus.call("publish", type="files", files=["src/coordinator/wake.py"], commits=["def fix"])
    [item] = bus.call("architect.queue")["waiting"]
    assert item["kind"] == "debt" and item["debts"] == ["d1", "d2"]
    ran = architect_queue.step()
    assert ran["debts"] == ["d1", "d2"] and "Diagram debt" in started[0] and "mcp__bus__diagram_clear" in started[0] and "mcp__bus__architect_end" in started[0]
    assert bus.call("architect.queue")["waiting"] == []
    # A run that ends with its debt still open is raised to the Overwatcher, not run again by itself.
    architect_left()
    assert architect_queue.step() is None and len(started) == 1
    [failure] = bus.call("failures")
    assert failure["kind"] == "debt-open" and failure["to"] == "overwatch" and "d1, d2" in failure["text"]
    # New debt after the run is new work.
    bus.call("publish", type="files", files=["src/coordinator/bus.py"], commits=["ghi fix"])
    assert architect_queue.step()["debts"] == ["d3"]


def test_plan_reviews_run_before_diagram_debt(started):
    team()
    architect_runs()
    architect_left()
    bus.call("publish", type="files", files=["src/coordinator/bus.py"], commits=["abc fix"])
    planner_says()
    assert [i["kind"] for i in bus.call("architect.queue")["waiting"]] == ["plan", "debt"]
    assert architect_queue.step()["kind"] == "plan"


def test_a_refused_start_puts_the_item_back(monkeypatch):
    team()
    architect_runs()
    architect_left()
    planner_says()

    def refused(task="", remote_control=True):
        raise bus.Refused("the Soft Limit holds new starts")

    monkeypatch.setattr(architect, "start", refused)
    with pytest.raises(bus.Refused):
        architect_queue.step()
    [item] = bus.call("architect.queue")["waiting"]
    assert item["id"] == "w1" and "Soft Limit" in item["why"]


def test_an_item_taken_but_never_started_waits_again():
    team()
    architect_runs()
    architect_left()
    planner_says()
    assert bus.call("architect.next")["id"] == "w1"
    # The server stopped before the start was recorded: the next look puts it back and takes it again.
    assert bus.call("architect.next")["id"] == "w1"


def test_a_paused_system_starts_no_architect_work(started):
    team()
    architect_runs()
    architect_left()
    planner_says()
    bus.call("pause")
    assert architect_queue.step() is None and started == []


def test_only_the_server_job_takes_or_starts_work():
    team()
    token = identity.launch("maintainer", "maintainer", "", "overwatch")["token"]
    with pytest.raises(bus.Refused, match="only the server's architect job"):
        bus.call("architect.next", auth=(token, None))
    with pytest.raises(bus.Refused, match="only the server's architect job"):
        bus.call("architect.started", id="w1", session="s", auth=(token, None))


def test_the_architect_job_is_registered():
    assert "architect" in [job.name for job in jobs.registry()]


def test_the_page_shows_what_the_architect_is_doing_and_the_queue(page, started):  # noqa: F811
    team()
    html = web._effort_view(architect_page(), "csrf")
    assert "Off; queued work starts a fresh Architect" in html and "Nothing queued" in html
    architect_runs()
    planner_says()
    html = web._effort_view(architect_page(), "csrf")
    assert "In a meeting with Sean" in html and "Queue (1)" in html and "Plan reaper for planner-reaper" in html
    architect_left()
    architect_queue.step()
    html = web._effort_view(architect_page(), "csrf")
    assert "Reviewing: Plan reaper for planner-reaper" in html and "Nothing queued" in html
    maintainer_says("thanks")
    html = web._effort_view(architect_page(), "csrf")
    assert "Filed (1), read with the next run" in html and "Filed from maintainer" in html
