import json

import pytest

from coordinator import agents, messages, settings
from coordinator.bus import SEAN, Bus
from coordinator.core import Refused


def test_a_message_type_checks_its_body():
    messages.validate("message", {"to": "a", "text": "hi"})
    with pytest.raises(messages.Invalid, match="'text' is a required property"):
        messages.validate("message", {"to": "a"})
    with pytest.raises(messages.Invalid, match="'from' was unexpected"):
        messages.validate("message", {"to": "a", "text": "x", "from": "me"})
    with pytest.raises(messages.Invalid, match="is not of type 'string'"):
        messages.validate("status", {"text": 3})
    with pytest.raises(messages.Invalid, match="unknown message type"):
        messages.validate("shout", {})


def test_the_bus_survives_a_restart(tmp_path):
    bus = Bus(tmp_path / "bus.json")
    bus.add_session("a", kind="agent")
    bus.record("sean", "a", "message", {"to": "a", "text": "hi"})
    again = Bus(tmp_path / "bus.json")
    assert again.session("a")["kind"] == "agent"
    assert [m["body"]["text"] for m in again.pending("a")] == ["hi"]


def test_an_agent_type_is_parsed_from_its_front_matter():
    kind = agents.parse("x", '+++\ndescription = "d"\nmodel = "sonnet"\nfiles = ["~/a"]\n+++\nBe good.\n')
    assert (kind.description, kind.model, kind.files, kind.prompt) == ("d", "sonnet", ("~/a",), "Be good.")
    with pytest.raises(agents.BadType, match="unknown fields"):
        agents.parse("x", '+++\ndescription = "d"\nrole = "boss"\n+++\n')
    with pytest.raises(agents.BadType, match="description"):
        agents.parse("x", "+++\n+++\n")


def test_the_repo_agent_types_all_load():
    assert "free" in agents.load()


def test_a_launch_runs_exactly_the_agent_type(tmp_path):
    kind = agents.AgentType("t", "d", prompt="Body.", model="sonnet", permission_mode="auto", settings={"env": {"A": "1"}},
                            mcp={"other": {"command": "x"}})
    launch = agents.prepare(kind, "t-1", "tok", "http://127.0.0.1:9", tmp_path, "do it", parent="sean-1")
    argv = launch.argv
    assert argv[0] == "claude" and argv[-3:] == ["--name", "t-1", "do it"]
    for flag, value in (("--model", "sonnet"), ("--permission-mode", "auto"), ("--name", "t-1")):
        assert argv[argv.index(flag) + 1] == value
    assert "--strict-mcp-config" in argv and not any("channels" in a for a in argv)
    mcp = json.loads((launch.folder / "mcp.json").read_text())["mcpServers"]
    assert set(mcp) == {"bus", "other"} and mcp["bus"]["env"]["COORD_TOKEN"] == "tok"
    assert json.loads((launch.folder / "settings.json").read_text()) == {"env": {"A": "1"}}
    prompt = (launch.folder / "prompt.md").read_text()
    assert prompt.startswith("Body.") and "started by sean-1" in prompt


def test_a_message_reaches_any_live_session_and_is_delivered_once(system):
    system.bus.add_session("a", kind="agent")
    system.bus.add_session("b", kind="agent")
    assert system.send("a", "message", {"to": "b", "text": "hello"})["to"] == "b"
    got = system.next_events("b", 0)
    assert got["catalog"] is True
    kinds = [e["kind"] for e in got["events"]]
    assert kinds == ["catalog", "message"]
    msg = got["events"][1]
    assert (msg["from"], msg["body"]["text"]) == ("a", "hello")
    system.ack("b", [msg["id"]], True)
    assert system.next_events("b", 0) == {"events": [], "catalog": False}


def test_the_catalog_comes_again_when_it_changes(system):
    system.bus.add_session("a", kind="agent")
    system.ack("a", [], True)
    system.bus.bump_catalog()
    got = system.next_events("a", 0)
    assert got["events"][0]["kind"] == "catalog"
    assert {t["name"] for t in got["events"][0]["messages"]} == {"message", "start", "stop", "status", "read"}


def test_a_message_to_an_unknown_or_ended_session_is_refused(system):
    system.bus.add_session("a", kind="agent")
    with pytest.raises(Refused, match="no Session"):
        system.send("a", "message", {"to": "nobody", "text": "x"})
    system.bus.add_session("gone", kind="agent", ended="2026-01-01T00:00:00+00:00")
    with pytest.raises(Refused, match="ended"):
        system.send("a", "message", {"to": "gone", "text": "x"})


def test_a_message_to_sean_is_kept_for_the_page(system):
    system.bus.add_session("a", kind="agent")
    system.send("a", "message", {"to": SEAN, "text": "done"})
    assert system.bus.snapshot()["messages"][-1]["to"] == SEAN


def test_start_records_the_agent_under_its_parent(system, tmp_path):
    system.bus.add_session("a", kind="agent", cwd=str(tmp_path), repo="acme/api")
    out = system.send("a", "start", {"type": "free", "task": "look around"})
    assert out == {"started": "free-1"}
    rec = system.bus.session("free-1")
    assert (rec["parent"], rec["task"], rec["cwd"], rec["repo"], rec["kind"]) == ("a", "look around", str(tmp_path), "acme/api", "agent")
    assert system.send("a", "start", {"type": "free", "task": "again"}) == {"started": "free-2"}
    with pytest.raises(Refused, match="unknown Agent Type"):
        system.send("a", "start", {"type": "boss", "task": "x"})


def test_status_is_shown_and_logged(system):
    system.bus.add_session("a", kind="agent")
    system.send("a", "status", {"text": "reading"})
    assert system.bus.session("a")["status"] == "reading"


def test_only_agents_are_stopped(system):
    system.bus.add_session("u", kind="user")
    system.bus.add_session("a", kind="agent")
    with pytest.raises(Refused, match="User Session"):
        system.send(SEAN, "stop", {"to": "u"})
    system.send(SEAN, "stop", {"to": "a"})
    assert system.bus.session("a")["ended"]


def pane(pid, cs, status="idle", title="t"):
    return {"pane_id": pid, "agent": "claude", "agent_status": status, "agent_session": {"value": cs}, "workspace_id": "w1",
            "terminal_title_stripped": title, "cwd": "/x"}


def test_herdr_panes_become_sessions_and_agents_are_matched_by_session_id(system):
    system.bus.add_session("free-1", kind="agent", claude_session="aaaa-1111", herdr="starting")
    system.sync([pane("w1:p1", "aaaa-1111", "working"), pane("w1:p2", "bbbbbbbb-2", "idle", "my work"),
                 {"pane_id": "w1:p3", "agent": None}])
    assert system.bus.session("free-1")["herdr"] == "working"
    user = system.bus.session("user-bbbbbbbb")
    assert (user["kind"], user["title"], user["pane"], user["wired"]) == ("user", "my work", "w1:p2", False)


def test_a_session_gone_from_herdr_ends_and_returns_when_resumed(system):
    system.sync([pane("w1:p2", "bbbbbbbb-2")])
    system.sync([])
    assert system.bus.session("user-bbbbbbbb")["herdr"] == "gone"
    system.sync([pane("w1:p9", "bbbbbbbb-2")])
    rec = system.bus.session("user-bbbbbbbb")
    assert rec["ended"] is None and rec["pane"] == "w1:p9"


def test_a_just_started_agent_is_not_ended_before_herdr_sees_it(system):
    system.bus.add_session("free-1", kind="agent", claude_session="c", herdr="starting")
    system.sync([])
    assert system.bus.session("free-1")["ended"] is None


def test_a_new_agent_gets_the_catalog_in_its_prompt_not_as_a_push(system, tmp_path):
    system.bus.add_session("a", kind="agent", cwd=str(tmp_path))
    name = system.send("a", "start", {"type": "free", "task": "x"})["started"]
    prompt = (system.state / "agents" / name / "prompt.md").read_text()
    assert "The bus catalog." in prompt and "- free:" in prompt and "- start (type, task, repo?)" in prompt and "Repos an agent can start in: acme/api." in prompt
    assert system.next_events(name, 0) == {"events": [], "catalog": False}
    system.bus.bump_catalog()
    assert system.next_events(name, 0)["catalog"] is True


class FakeHerdr:
    def __init__(self, blocked=()):
        self.prompts, self.blocked = [], set(blocked)

    def prompt(self, pane, text, wait_ms=None):
        from coordinator.herdr import HerdrError
        if pane in self.blocked:
            raise HerdrError("agent.prompt: agent_blocked")
        self.prompts.append((pane, text))
        return {}


def test_read_gives_unread_messages_once(system):
    system.bus.add_session("a", kind="agent")
    system.bus.add_session("b", kind="agent")
    system.send("a", "message", {"to": "b", "text": "one"})
    got = system.send("b", "read", {})
    assert [m["body"]["text"] for m in got["messages"]] == ["one"] and "catalog" in got
    assert system.send("b", "read", {}) == {"messages": []}


def test_an_idle_session_with_mail_is_woken_once_and_a_dialog_is_skipped(system):
    system.herdr = FakeHerdr(blocked={"w1:p9"})
    system.bus.add_session("b", kind="agent", pane="w1:p2", herdr="idle")
    system.bus.add_session("busy", kind="agent", pane="w1:p3", herdr="working")
    system.bus.add_session("dialog", kind="agent", pane="w1:p9", herdr="idle")
    system.bus.add_session("unwired", kind="user", pane="w1:p4", herdr="idle")
    for to in ("b", "busy", "dialog", "unwired"):
        system.send("sean", "message", {"to": to, "text": "hi"})
    assert system.wake_step() == ["b"]
    assert system.herdr.prompts == [("w1:p2", "BUS: 1 new from sean. Read them with the bus send tool, type read.")]
    assert system.wake_step() == []
    system.send("b", "read", {})
    system.send("sean", "message", {"to": "b", "text": "again"})
    assert system.wake_step() == ["b"]


def test_an_agent_whose_tab_is_open_but_shows_no_claude_is_never_gone(system):
    system.bus.add_session("free-1", kind="agent", claude_session="c", herdr="starting", pane="w1:p5", started="2020-01-01T00:00:00+00:00")
    system.sync([{"pane_id": "w1:p5", "agent": None}])
    rec = system.bus.session("free-1")
    assert rec["ended"] is None and rec["herdr"] == "starting"
    system.sync([])
    assert system.bus.session("free-1")["herdr"] == "gone"


def test_agents_sean_starts_and_his_wired_sessions_get_remote_control(system, tmp_path):
    system.bus.add_session("a", kind="agent", cwd=str(tmp_path))
    mine = system.send("sean", "start", {"type": "free", "task": "x", "repo": "acme/api"})["started"]
    theirs = system.send("a", "start", {"type": "free", "task": "x"})["started"]
    argv = lambda n: json.loads((system.state / "agents" / n / "launch.json").read_text())
    assert argv(mine)[argv(mine).index("--remote-control") + 1] == mine
    assert "--remote-control" not in argv(theirs)
    launch = system.wire_here("free", "w1:p1", "w1", str(tmp_path))
    assert launch.argv[launch.argv.index("--remote-control") + 1] == "sean-1"


def test_settings_have_defaults_are_checked_and_take_effect_at_once(system, tmp_path):
    assert system.setting("wake_retry_seconds") == 60
    with pytest.raises(settings.Invalid, match="is not of type 'integer'"):
        system.change_settings({"wake_retry_seconds": "soon"})
    with pytest.raises(settings.Invalid, match="no repos folder"):
        system.change_settings({"development_root": "/no/such"})
    with pytest.raises(settings.Invalid, match="'colour' was unexpected"):
        system.change_settings({"colour": "red"})
    system.change_settings({"remote_control_for_sean": False})
    name = system.send("sean", "start", {"type": "free", "task": "x", "repo": "acme/api"})["started"]
    assert "--remote-control" not in json.loads((system.state / "agents" / name / "launch.json").read_text())


def test_only_real_clones_are_repos_and_a_start_must_name_one(system, tmp_path, monkeypatch):
    assert system.repo_list() == ["acme/api"]
    name = system.send("sean", "start", {"type": "free", "task": "x", "repo": "acme/api"})["started"]
    rec = system.bus.session(name)
    assert (rec["repo"], rec["cwd"]) == ("acme/api", str(tmp_path / "Development" / "repos" / "acme" / "api"))
    for bad in ("acme/notes", "acme/wt", "../etc"):
        with pytest.raises(Refused, match="no repo"):
            system.send("sean", "start", {"type": "free", "task": "x", "repo": bad})
    with pytest.raises(Refused, match="name the repo"):
        system.send("sean", "start", {"type": "free", "task": "x"})
    monkeypatch.setenv("HOME", str(tmp_path))
    system.change_settings({"development_root": "~/Development"})
    assert system.repo_list() == ["acme/api"]


def test_repos_are_listed_in_case_insensitive_order(system, tmp_path):
    for repo in ("Zeta/b", "alpha/a"):
        (tmp_path / "Development" / "repos" / repo / ".git").mkdir(parents=True)
    system.repos = type(system.repos)()
    assert system.repo_list() == ["acme/api", "alpha/a", "Zeta/b"]
