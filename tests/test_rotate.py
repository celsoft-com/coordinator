import argparse
import json
import subprocess
from pathlib import Path
from datetime import datetime, timedelta, timezone

import pytest

from coordinator import agents, bus, cli, herdr, messages, recall
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401


def write_transcript(root, cwd, session, started, compactions):
    folder = root / agents.re.sub(r"[^A-Za-z0-9]", "-", cwd)
    folder.mkdir(parents=True, exist_ok=True)
    entries = [{"type": "user", "timestamp": started, "message": {"content": "hi"}}]
    entries += [{"type": "system", "subtype": "compact_boundary", "timestamp": started}] * compactions
    entries += [{"type": "assistant", "timestamp": started, "message": {"model": "claude-opus-5-5", "content": []}},
                {"type": "assistant", "timestamp": started, "message": {"model": "<synthetic>", "content": []}}]
    (folder / f"{session}.jsonl").write_text("\n".join(json.dumps(e) for e in entries) + "\n")


def ago(**delta):
    return (datetime.now(timezone.utc) - timedelta(**delta)).isoformat().replace("+00:00", "Z")


def test_session_stats_count_compactions_and_age(tmp_path, monkeypatch):
    monkeypatch.setattr(agents, "PROJECTS", tmp_path)
    agent = {"cwd": "/r/pages", "agent_session": {"value": "s1"}}
    write_transcript(tmp_path, "/r/pages", "s1", ago(hours=5, minutes=3), 1)
    stats = agents.session_stats(agent)
    assert (stats["age"], stats["compactions"], stats["model"], "rotate_due" in stats) == ("5h3m", 1, "claude-opus-5-5", False)
    write_transcript(tmp_path, "/r/pages", "s1", ago(hours=5), 2)
    assert agents.session_stats(agent)["rotate_due"] == "yes"
    write_transcript(tmp_path, "/r/pages", "s1", ago(days=4, hours=3), 0)
    assert agents.session_stats(agent) | {"started": None} == {"started": None, "age": "4d3h", "compactions": 0, "model": "claude-opus-5-5", "rotate_due": "yes"}
    assert agents.session_stats({"cwd": "/r/pages", "agent_session": {"value": "nope"}}) == {}


@pytest.fixture
def pane(dirs, tmp_path, monkeypatch):  # noqa: F811
    repo = tmp_path / "pages"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    (repo / ".gitignore").write_text("node_modules/\n")
    subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "init"], check=True)
    (repo / "node_modules").mkdir()
    (repo / "node_modules" / "x.js").write_text("ignored")
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2:p3", cwd=str(repo), kind="claude", focus="draft previews")
    state = {"status": "done", "session": "old", "live": True, "calls": [], "prompts": []}
    note = "Task: draft previews\nState: tests pass\nBranch: main\nPR: none\nNext step: open PR\nDecisions made: previews live under /draft (AGENTS.md)\nUnsaved work: none"
    monkeypatch.setattr(agents.time, "sleep", lambda s: None)
    # The server's Throttle job keeps the level fresh; without one no start, and so no Rotation, is allowed.
    bus.write(["throttle", "level"], {"level": "ok", "why": [], "at": datetime.now(timezone.utc).isoformat()})

    def call(*args):
        state["calls"].append(args)
        if args[:2] == ("agent", "get"):
            return {"agent": {"pane_id": "w2:p3", "cwd": str(repo), "agent_status": state["status"], "agent_session": {"value": state["session"]}}}
        return {}

    def prompt(target, text):
        state["prompts"].append(text)
        if text == "/exit":
            state["live"] = False

    def start(name, pane_id, kind, args):
        state.update(live=True, session="new", started=(name, pane_id, kind), args=args)

    monkeypatch.setattr(herdr, "call", call)
    monkeypatch.setattr(herdr, "prompt", prompt)
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p, "agent_session": {"value": state["session"]}} if state["live"] else None)
    monkeypatch.setattr(herdr, "start_agent", start)
    monkeypatch.setattr(herdr, "label_tab", lambda p, label: state.update(label=label))
    monkeypatch.setattr(messages, "brief", lambda agent, text: state["prompts"].append(text))
    monkeypatch.setattr(agents, "transcript_said", lambda cwd, session: state.get("note", note))
    return state, repo, effort


def test_rotate_hands_off_and_restarts_in_place(pane, capsys):
    state, repo, effort = pane
    cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    result = json.loads(capsys.readouterr().out)
    assert (result["old_session"], result["new_session"]) == ("old", "new")
    assert state["started"] == ("conv-pages", "w2:p3", "claude") and state["label"] == "conv-pages · draft previews"
    assert state["prompts"][0] == "/exit"
    brief = state["prompts"][1]
    # The role comes from the start hooks (roles.py); the brief carries only the Orders and Handoff Note.
    assert "orders" in brief and "Next step: open PR" in brief and "AGENTS.md" in brief and "AskUserQuestion" not in brief
    assert any(c[:3] == ("agent", "prompt", "w2:p3") and c[3] == agents.HANDOFF for c in state["calls"])
    saved = effort.dir / "handoffs"
    assert Path(result["handoff"]).read_text().startswith("Task: draft previews")
    assert Path(result["handoff"]).with_suffix(".brief.md").read_text() == brief
    assert effort.roster["conv-pages"]["session"] == "new" and effort.journal(1)[0]["event"] == "rotated"
    settings = state["args"][state["args"].index("--settings") + 1]
    loaded = json.loads(Path(settings).read_text())
    assert loaded["autoMemoryEnabled"] is False
    hook = loaded["hooks"]["SessionStart"][0]
    assert hook["matcher"] == "compact" and "coordinator.recall" in hook["hooks"][0]["command"]
    args = state["args"]
    assert args[args.index("--model") + 1] == "opus" and args[args.index("--allowedTools") + 1] == "mcp__bus"


def test_rotate_works_without_orders(pane, capsys):
    state, repo, effort = pane
    (effort.dir / "orders.md").unlink()
    cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    assert "# Orders" not in state["prompts"][1] and "Next step: open PR" in state["prompts"][1]


def test_rotate_that_fails_to_brief_says_where_the_brief_is(pane, monkeypatch):
    state, repo, effort = pane

    def brief(agent, text):
        raise RuntimeError("the bus is down")

    monkeypatch.setattr(messages, "brief", brief)
    with pytest.raises(SystemExit, match=r"not briefed .*\.brief\.md"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    assert effort.journal(1)[0]["event"] == "rotate-unbriefed"


def test_rotate_whose_old_session_will_not_end_stops_and_keeps_it(pane, monkeypatch):
    state, repo, effort = pane

    def stuck(*a, **k):
        raise agents.AgentError("the Session in w2:p3 did not exit within 60s, nor after SIGTERM")

    monkeypatch.setattr(cli.ending, "end", stuck)
    with pytest.raises(SystemExit, match=r"not rotating conv-pages: its old Session would not end .* keeps running, and its Handoff Note is .*handoffs"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    assert state["live"] and state["session"] == "old" and "started" not in state
    assert effort.journal(1)[0]["event"] == "rotate-refused" and Path(effort.journal(1)[0]["handoff"]).exists()


def test_rotate_whose_new_session_could_not_start_ends_nothing(pane, monkeypatch):
    state, repo, effort = pane
    bus.write(["throttle", "level"], {"level": "soft", "why": ["swap 80%"], "at": datetime.now(timezone.utc).isoformat()})
    with pytest.raises(SystemExit, match=r"not rotating conv-pages: its new Session could not start \(the soft memory limit .*\); the old one keeps running"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    assert state["live"] and state["prompts"] == [] and not any(c[:2] == ("agent", "prompt") for c in state["calls"])
    # As a client process sees it with no server up: the server op cannot run.
    monkeypatch.setitem(bus.SERVER_OPS, "agent.may_start", (lambda: (_ for _ in ()).throw(bus.ServerDown("down")), 60))
    with pytest.raises(SystemExit, match=r"could not start \(the web server is down"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    assert state["live"] and state["prompts"] == []


def test_rotate_refuses_busy_agent_or_undescribed_unsaved_work(pane):
    state, repo, effort = pane
    state["status"] = "working"
    with pytest.raises(SystemExit, match="is working"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    state["status"] = "done"
    (repo / "draft.ts").write_text("x")
    with pytest.raises(SystemExit, match=r"unsaved work \(draft.ts\)"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=False))
    with pytest.raises(SystemExit, match="does not mention unsaved draft.ts"):
        cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=True))
    assert state["live"] and "/exit" not in state["prompts"]
    state["note"] = "Task: x\nUnsaved work: draft.ts, a half-done preview route"
    cli.cmd_rotate(argparse.Namespace(effort="conv", agent="conv-pages", force=True))
    assert state["session"] == "new"


def test_recall_reinjects_orders_task_and_handoff(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    effort = Effort.create("conv", "default")
    handoff = tmp_path / "h.md"
    handoff.write_text("Task: previews\nDecisions made: previews live under /draft (AGENTS.md)")
    effort.enlist("conv-pages", focus="draft previews", handoff=str(handoff))
    (effort.dir / "orders.md").write_text("Goal: ship draft previews.")
    monkeypatch.setattr(recall.sys, "argv", ["recall", "conv", "conv-pages"])
    recall.main()
    out = json.loads(capsys.readouterr().out)["hookSpecificOutput"]
    assert out["hookEventName"] == "SessionStart"
    text = out["additionalContext"]
    for part in ("you are conv-pages", recall.REREAD, "Current Task: draft previews", "previews live under /draft", "Goal: ship draft previews."):
        assert part in text


def test_agents_md_import_check(tmp_path):
    assert not recall.agents_md_unimported(str(tmp_path))
    (tmp_path / "AGENTS.md").write_text("rules")
    (tmp_path / "CLAUDE.md").write_text("# Repo")
    assert recall.agents_md_unimported(str(tmp_path))
    assert "issue log" in cli.follow_up(str(tmp_path))["follow_up"]
    (tmp_path / "CLAUDE.md").write_text("# Repo\n@AGENTS.md\n")
    assert not recall.agents_md_unimported(str(tmp_path)) and cli.follow_up(str(tmp_path)) == {}
