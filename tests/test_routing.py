import pytest

from coordinator import bus, identity


def team():
    for agent_id, role, effort, lead in (
        ("overwatch", "overwatch", "", None),
        ("coord-conv", "coordinator", "conv", "overwatch"),
        ("conv-api", "repo", "conv", "coord-conv"),
        ("conv-web", "repo", "conv", "coord-conv"),
        ("conv-api-security", "review", "conv", "conv-api"),
        ("maintainer", "maintainer", "", "overwatch"),
        ("planner-reaper", "planner", "plan:reaper", "overwatch"),
    ):
        identity.launch(agent_id, role, effort, lead)
        identity.claim(agent_id, f"s-{agent_id}")


def test_agents_talk_up_to_their_lead_and_down_to_their_own_agents():
    team()
    assert bus.call("talks_to", id="conv-api")["talks_to"] == {"coord-conv": "lead", "conv-api-security": "agent"}
    assert bus.call("talks_to", id="coord-conv")["talks_to"] == {"overwatch": "lead", "conv-api": "agent", "conv-web": "agent"}
    assert bus.call("talks_to", id="overwatch")["talks_to"] == {"coord-conv": "agent", "maintainer": "agent", "planner-reaper": "agent"}
    # A Review Agent's replies go only back to the agent it reviews for.
    assert bus.call("talks_to", id="conv-api-security")["talks_to"] == {"conv-api": "lead"}


def test_an_agent_made_open_talks_to_all_but_reviews_and_silent_planners_stay_closed():
    team()
    bus.call("open", id="conv-web")
    assert bus.call("talks_to", id="conv-web")["talks_to"] == {
        "coord-conv": "lead", "overwatch": "open", "conv-api": "open", "conv-api-security": "open", "maintainer": "open"}
    assert bus.call("talks_to", id="maintainer")["talks_to"] == {"overwatch": "lead", "conv-web": "open"}
    assert "conv-web" not in bus.call("talks_to", id="conv-api-security")["talks_to"]
    with pytest.raises(bus.Refused, match="only the Overwatcher"):
        bus.call("open", id="conv-api", auth=(identity.launch("conv-api", "repo", "conv", "coord-conv")["token"], None))


def test_a_planner_talks_only_with_sean_until_its_plan_is_approved():
    team()
    token = identity.launch("planner-reaper", "planner", "plan:reaper", "overwatch")["token"]
    assert bus.call("talks_to", id="planner-reaper")["talks_to"] == {}
    with pytest.raises(bus.Refused, match="does not talk to overwatch"):
        bus.call("send", to="overwatch", text="q?", auth=(token, None))
    told = bus.call("publish", type="plan", agent="planner-reaper", about="approved", text="Plan reaper approved.")
    assert told["to"] == ["overwatch"] and bus.call("inbox", id="overwatch")[0]["text"] == "Plan reaper approved."
    assert bus.call("talks_to", id="planner-reaper")["talks_to"] == {"overwatch": "lead"}
    assert bus.call("send", to="lead", text="thanks", auth=(token, None))["to"] == "overwatch"


def test_messages_reach_only_related_agents_and_inboxes_mark_them_read():
    team()
    token = identity.launch("conv-api", "repo", "conv", "coord-conv")["token"]
    sent = bus.call("send", to="lead", text="PR is up", auth=(token, None))
    assert sent["from"] == "conv-api" and sent["to"] == "coord-conv"
    with pytest.raises(bus.Refused, match="conv-api does not talk to conv-web"):
        bus.call("send", to="conv-web", text="hi", auth=(token, None))
    first = bus.call("inbox", id="coord-conv")
    assert [m["text"] for m in first] == ["PR is up"] and bus.call("inbox", id="coord-conv") == []
    assert bus.call("inbox", id="coord-conv", all=True)[0]["read"]


def test_each_change_is_routed_by_its_type_to_exactly_the_agents_it_concerns():
    team()
    told = bus.call("publish", type="files", files=["roles/planner.md", "roles/coordinator.md", "CLAUDE.md", "tests/x.py"],
                    commits=["abc docs: x"])
    assert sorted(told["to"]) == ["coord-conv", "maintainer", "overwatch", "planner-reaper"]
    coord = bus.call("inbox", id="coord-conv")[0]["text"]
    assert "Re-read now: CLAUDE.md, roles/coordinator.md." in coord and "roles/planner.md" not in coord
    # A file the landing deleted is named as gone, never as one to re-read.
    bus.call("publish", type="files", files=["roles/coordinator.md", "harness/skills/coordinate/SKILL.md", "CLAUDE.md"],
             commits=["def refactor: y"], deleted=["roles/coordinator.md", "harness/skills/coordinate/SKILL.md"])
    coord = bus.call("inbox", id="coord-conv")[-1]["text"]
    assert "Re-read now: CLAUDE.md." in coord
    assert "Deleted, so no longer read: harness/skills/coordinate/SKILL.md, roles/coordinator.md." in coord
    assert bus.call("publish", type="lifecycle", agent="conv-api", text="conv-api exited")["to"] == ["coord-conv"]
    assert bus.call("publish", type="decision", agent="conv-web", text="q2: yes")["to"] == ["conv-web"]
    bus.call("agent.state", id="conv-web", to="retired")
    assert bus.call("publish", type="decision", agent="conv-web", text="q3: no")["to"] == []
    with pytest.raises(bus.Refused, match="no route"):
        bus.call("publish", type="gossip", text="x")


def test_the_architect_maintainer_and_every_planner_reach_each_other_from_the_start():
    # The Maintainer's message to the Architect was refused, and the Architect must judge a Plan before Sean approves it.
    team()
    identity.launch("architect", "architect", "architect:", "overwatch")
    planner = identity.launch("planner-reaper", "planner", "plan:reaper", "overwatch")["token"]
    assert bus.call("talks_to", id="planner-reaper")["talks_to"] == {"architect": "linked"}
    assert bus.call("talks_to", id="architect")["talks_to"] == {"overwatch": "lead", "maintainer": "linked", "planner-reaper": "linked"}
    assert bus.call("talks_to", id="maintainer")["talks_to"] == {"overwatch": "lead", "architect": "linked"}
    assert bus.call("send", to="architect", text="judge Plan reaper", auth=(planner, None))["to"] == "architect"
    bus.get().call("send", auth=(None, "s-maintainer"), to="architect", text="design question")
    # Nobody else gains a route to a Planner before approval.
    assert "planner-reaper" not in bus.call("talks_to", id="maintainer")["talks_to"]


def test_the_lead_that_opened_a_planner_tells_it_before_approval_but_the_planner_may_not_answer_it_yet():
    # The Overwatcher's plan tell to an unapproved Planner it had opened was refused.
    team()
    planner = identity.launch("planner-reaper", "planner", "plan:reaper", "overwatch")["token"]
    assert bus.get().call("send", auth=(None, "s-overwatch"), to="planner-reaper", text="OW>PLAN: look at gap 6")["to"] == "planner-reaper"
    with pytest.raises(bus.Refused, match="does not talk to overwatch"):
        bus.call("send", to="overwatch", text="q?", auth=(planner, None))


def test_an_agent_that_left_on_purpose_drops_out_of_talks_to():
    # The Overwatcher still listed planner-architect after it handed off its Plan and exited.
    team()
    bus.call("publish", type="plan", agent="planner-reaper", about="approved", text="Plan reaper approved.")
    assert "planner-reaper" in bus.call("talks_to", id="overwatch")["talks_to"]
    bus.call("agent.state", id="planner-reaper", to="stopping", why="Plan Handoff")
    bus.call("agent.state", id="planner-reaper", to="stopped")
    assert "planner-reaper" not in bus.call("talks_to", id="overwatch")["talks_to"]
    # An agent that exited unasked still counts: it comes back and reads what waits for it.
    bus.call("agent.state", id="coord-conv", to="exited")
    assert "coord-conv" in bus.call("talks_to", id="overwatch")["talks_to"]


def test_a_lead_keeps_talking_to_a_released_worker_it_started_until_it_retires():
    # The Maintainer had to re-attach a released worker to send it a review: released agents had dropped out of talks_to.
    team()
    bus.call("agent.state", id="conv-web", to="released")
    assert "conv-web" in bus.call("talks_to", id="coord-conv")["talks_to"]
    assert "conv-web" not in bus.call("talks_to", id="conv-api")["talks_to"]
    bus.get().call("send", auth=(None, "s-coord-conv"), to="conv-web", text="review notes")
    bus.call("agent.state", id="conv-web", to="retired")
    assert "conv-web" not in bus.call("talks_to", id="coord-conv")["talks_to"]
    with pytest.raises(bus.Refused, match="does not talk to conv-web"):
        bus.get().call("send", auth=(None, "s-coord-conv"), to="conv-web", text="x")
