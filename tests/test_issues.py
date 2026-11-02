"""The issue tracker's rules: unique slugs per repo, held by one lane of its own repo, handed over only by agreement or once
its holder has no live agent, and ended only by an explicit close."""

import pytest

from conftest import add, clone
from coordinator.model import SEAN, IssueState
from coordinator.system import Refused

A, B, OTHER = "acme/api@a", "acme/api@b", "acme/web@c"
ISSUE = "acme/api#fix-login"


@pytest.fixture
def lanes(system, tmp_path):
    clone(tmp_path / "Development" / "repos" / "acme" / "web")
    system.catalogs.repos._cache = None
    add(system, "sa", repo="acme/api", key="a")
    add(system, "sb", repo="acme/api", key="b")
    add(system, "sc", repo="acme/web", key="c")
    return system


def send(system, sender, type_name, **body):
    return system.messaging.send(sender, type_name, body)


def read(system, lane):
    return system.messaging.send(lane, "read", {})["messages"]


def test_anyone_opens_an_issue_in_any_repo_with_a_slug_unique_in_that_repo(lanes):
    assert send(lanes, A, "issue_open", slug="fix-login", title="Fix login")["issue"] == ISSUE
    assert send(lanes, OTHER, "issue_open", slug="from-web", title="From web", repo="acme/api", description="d")["issue"] == "acme/api#from-web"
    assert send(lanes, OTHER, "issue_open", slug="fix-login", title="Its own")["issue"] == "acme/web#fix-login"
    with pytest.raises(Refused, match="acme/api#fix-login already exists"):
        send(lanes, B, "issue_open", slug="fix-login", title="again")
    with pytest.raises(Refused, match="name the repo"):
        send(lanes, SEAN, "issue_open", slug="x", title="t")
    assert send(lanes, SEAN, "issue_open", slug="x", title="t", repo="acme/api")["opened_by"] == SEAN


def test_only_a_lane_of_the_issues_own_repo_may_take_it(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    for who, why in ((OTHER, "works in another repo"), (SEAN, "sean is not one")):
        with pytest.raises(Refused, match=why):
            send(lanes, who, "issue_take", issue=ISSUE)
    assert send(lanes, B, "issue_take", issue=ISSUE)["holder"] == B


def test_a_held_issue_is_taken_only_once_its_holder_has_no_live_agent(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    send(lanes, A, "issue_take", issue=ISSUE)
    with pytest.raises(Refused, match="held by acme/api@a, which has an agent running; ask"):
        send(lanes, B, "issue_take", issue=ISSUE)
    lanes.bus.update_session("sa", ended="2026-01-01T00:00:00+00:00")
    assert send(lanes, B, "issue_take", issue=ISSUE)["holder"] == B


def test_a_live_holder_hands_over_or_keeps_an_issue_it_was_asked_for(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    send(lanes, A, "issue_take", issue=ISSUE)
    assert send(lanes, B, "issue_ask", issue=ISSUE, reason="I have the fix")["request"]["by"] == B
    asked = read(lanes, A)[0]
    assert (asked["from"], asked["type"], asked["body"]["event"], asked["body"]["text"]) == (B, "issue", "asked", "I have the fix")
    with pytest.raises(Refused, match="acme/api@b does not hold"):
        send(lanes, B, "issue_hand_over", issue=ISSUE)
    kept = send(lanes, A, "issue_keep", issue=ISSUE, reason="almost done")
    assert kept["holder"] == A and kept["request"] is None
    assert read(lanes, B)[0]["body"] == {"issue": ISSUE, "event": "kept", "text": "almost done"}
    send(lanes, B, "issue_ask", issue=ISSUE, reason="please")
    handed = send(lanes, A, "issue_hand_over", issue=ISSUE)
    assert handed["holder"] == B and handed["request"] is None
    with pytest.raises(Refused, match="no one has asked"):
        send(lanes, B, "issue_hand_over", issue=ISSUE)


def test_asking_needs_a_live_holder(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    with pytest.raises(Refused, match="has no live holder; take it instead"):
        send(lanes, B, "issue_ask", issue=ISSUE, reason="r")


def test_the_holder_releases_and_comments_reach_the_holder(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    send(lanes, A, "issue_take", issue=ISSUE)
    send(lanes, SEAN, "issue_comment", issue=ISSUE, text="looks right")
    assert read(lanes, A)[0]["body"]["event"] == "commented"
    with pytest.raises(Refused, match="does not hold"):
        send(lanes, B, "issue_release", issue=ISSUE)
    assert send(lanes, A, "issue_release", issue=ISSUE)["holder"] is None


def test_only_an_explicit_close_ends_an_issue_and_a_closed_one_cannot_be_taken(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    send(lanes, A, "issue_take", issue=ISSUE)
    lanes.bus.update_session("sa", ended="2026-01-01T00:00:00+00:00")
    assert lanes.bus.issue(ISSUE).state is IssueState.OPEN and lanes.bus.issue(ISSUE).holder == A
    closed = send(lanes, SEAN, "issue_close", issue=ISSUE, note="fixed in 1a2b3c")
    assert (closed["state"], closed["holder"], closed["closed_by"]) == ("closed", None, SEAN)
    with pytest.raises(Refused, match="is closed"):
        send(lanes, B, "issue_take", issue=ISSUE)


def test_issues_are_listed_by_repo_state_and_holder(lanes):
    send(lanes, A, "issue_open", slug="one", title="t")
    send(lanes, A, "issue_open", slug="two", title="t")
    send(lanes, OTHER, "issue_open", slug="three", title="t")
    send(lanes, A, "issue_take", issue="acme/api#one")
    send(lanes, A, "issue_close", issue="acme/api#two", note="n")
    listed = lambda **f: [i["issue"] for i in send(lanes, A, "issues", **f)["issues"]]
    assert listed(repo="acme/api") == ["acme/api#one", "acme/api#two"]
    assert listed(state="open") == ["acme/api#one", "acme/web#three"]
    assert listed(holder=A) == ["acme/api#one"]


def test_anyone_opens_an_issue_held_by_a_lane_of_its_repo_their_own_or_another(lanes):
    assert send(lanes, A, "issue_open", slug="tidy-up", title="Tidy the router", holder=A)["holder"] == A
    assert send(lanes, OTHER, "issue_open", slug="for-b", title="t", repo="acme/api", holder=B)["holder"] == B
    with pytest.raises(Refused, match="works in another repo"):
        send(lanes, A, "issue_open", slug="wrong", title="t", holder=OTHER)
    assert lanes.bus.issue("acme/api#wrong") is None


def test_anyone_assigns_a_free_issue_to_a_lane_of_its_repo(lanes):
    send(lanes, A, "issue_open", slug="fix-login", title="t")
    assert send(lanes, SEAN, "issue_assign", issue=ISSUE, to=B)["holder"] == B
    with pytest.raises(Refused, match="held by acme/api@b, which has an agent running"):
        send(lanes, OTHER, "issue_assign", issue=ISSUE, to=A)
    with pytest.raises(Refused, match="works in another repo"):
        send(lanes, A, "issue_assign", issue="acme/web#nope", to=A)


def order(system, repo="acme/api"):
    return [i["slug"] for i in send(system, SEAN, "issues", repo=repo, state="open")["issues"]]


@pytest.fixture
def three(lanes):
    for slug in ("one", "two", "three"):
        send(lanes, SEAN, "issue_open", slug=slug, title=slug, repo="acme/api")
    send(lanes, SEAN, "issue_open", slug="elsewhere", title="e", repo="acme/web")
    return lanes


def test_a_new_issue_goes_last_in_its_repos_order(three):
    assert order(three) == ["one", "two", "three"]
    assert order(three, "acme/web") == ["elsewhere"]


def test_an_issue_moves_to_the_top_or_one_place_up_or_down(three):
    send(three, SEAN, "issue_move", issue="acme/api#three", to="top")
    assert order(three) == ["three", "one", "two"]
    send(three, A, "issue_move", issue="acme/api#two", to="up")
    assert order(three) == ["three", "two", "one"]
    send(three, SEAN, "issue_move", issue="acme/api#three", to="down")
    assert order(three) == ["two", "three", "one"]
    send(three, SEAN, "issue_move", issue="acme/api#one", to="down")
    send(three, SEAN, "issue_move", issue="acme/api#two", to="up")
    assert order(three) == ["two", "three", "one"]
    assert order(three, "acme/web") == ["elsewhere"]


def test_a_closed_issue_does_not_move(three):
    send(three, SEAN, "issue_close", issue="acme/api#one", note="done")
    with pytest.raises(Refused, match="closed"):
        send(three, SEAN, "issue_move", issue="acme/api#one", to="top")


def test_taking_with_no_issue_named_takes_the_first_free_one_in_order(three):
    send(three, SEAN, "issue_move", issue="acme/api#three", to="top")
    send(three, SEAN, "issue_assign", issue="acme/api#one", to=B)
    assert send(three, A, "issue_take")["issue"] == "acme/api#three"
    assert send(three, A, "issue_take")["issue"] == "acme/api#two"
    with pytest.raises(Refused, match="no open issue in acme/api is free"):
        send(three, A, "issue_take")
    assert send(three, OTHER, "issue_take")["issue"] == "acme/web#elsewhere"
    with pytest.raises(Refused, match="name the issue"):
        send(three, SEAN, "issue_take")
