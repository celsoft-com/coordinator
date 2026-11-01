import json
import subprocess
import threading
import urllib.request

import pytest

from conftest import inbox, register
from coordinator import agents, bus, busserver, cli, herdr, identity, repair, restart, setup, system
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401
from test_land import git, live  # noqa: F401

OVERWATCH = {"id": "overwatch", "role": "overwatch", "effort": ""}
MAINTAINER = {"id": "maintainer", "role": "maintainer", "effort": ""}


@pytest.fixture
def snap(monkeypatch):
    view = {"agents": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: view)
    monkeypatch.setattr(restart, "bare", lambda pane: False)
    return view


def test_agents_check_names_each_agent_needing_repair_and_its_fix(dirs, snap):  # noqa: F811
    conv = Effort.create("conv", "default")
    conv.enlist("conv-api", pane_id="w2:p1", cwd="/elsewhere/api", role="dev")
    conv.enlist("conv-web", pane_id="w2:p2", cwd="/elsewhere/web", role="dev")
    snap["agents"] = [{"pane_id": "w2:p1", "agent_status": "idle", "agent_session": {"value": "s9"}}]
    identity.launch("coord-conv", "coordinator", "conv", "overwatch", pane="w1:p1", cwd="/elsewhere")
    identity.launch("conv-web", "repo", "conv", "coord-conv", mcp=False, pane="w2:p2", cwd="/elsewhere/web")
    identity.claim("conv-web", "s-web")
    bus.call("agent.state", id="coord-conv", to="exited")
    found = {f["agent"]: f for f in repair.agents_check(None)}
    assert found["conv-api"]["problems"] == ["no bus identity"] and found["conv-api"]["fix"] == "adopt conv-api"
    assert found["conv-web"]["problems"] == ["launched without the bus MCP tools", "its lead coord-conv is exited"]
    assert found["conv-web"]["fix"] == "adopt conv-web, then settle conv-web"


def test_adopt_registers_a_session_the_bus_never_knew_and_restarts_it_with_its_flags(dirs, snap, monkeypatch):  # noqa: F811
    conv = Effort.create("conv", "default")
    conv.enlist("conv-api", pane_id="w2:p1", cwd="/elsewhere/api", role="dev")
    register(("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"))
    snap["agents"] = [{"pane_id": "w2:p1", "agent_status": "working", "agent_session": {"value": "s9"}}]
    with pytest.raises(bus.Refused, match="may not adopt conv-api"):
        repair.adopt({"id": "conv-web", "role": "repo", "effort": "conv"}, "conv-api")
    with pytest.raises(bus.Refused, match="conv-api is working; adopt it once Herdr shows it idle"):
        repair.adopt({"id": "coord-conv", "role": "coordinator", "effort": "conv"}, "conv-api")
    snap["agents"][0]["agent_status"] = "idle"
    monkeypatch.setattr(agents, "at_prompt", lambda pane: True)
    started = []
    monkeypatch.setattr(restart, "bring_back", lambda agent, live, brief, workspace: started.append((agent, brief)) or agent["pane"])
    result = repair.adopt(OVERWATCH, "conv-api")
    agent, brief = started[0]
    assert result["adopted"] == "conv-api" and result["session"] == "s9" and agent["session"] == "s9" and "bus MCP tools" in brief
    assert bus.call("agent.get", id="conv-api")["lead"] == "coord-conv"
    with pytest.raises(bus.Refused, match="restart_overwatcher"):
        register(("overwatch", "overwatch", "", None, "w0:p1"))
        repair.adopt(None, "overwatch")


def test_retire_closes_a_landed_worker_without_land_and_refuses_unlanded_work(live, capsys):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), pane="w9:p1", worktree=str(live["wt"]), branch="maint/demo-p1")
    with pytest.raises(bus.Refused, match="has commits not on main; land it, or release it first"):
        repair.retire(MAINTAINER, "demo-p1")
    with pytest.raises(bus.Refused, match="may not retire demo-p1"):
        repair.retire({"id": "coord-x", "role": "coordinator", "effort": "x"}, "demo-p1")
    git(live["main"], "merge", "--ff-only", "-q", "maint/demo-p1")
    (live["wt"] / "scratch.txt").write_text("x")
    with pytest.raises(bus.Refused, match="uncommitted work .*scratch.txt"):
        repair.retire(MAINTAINER, "demo-p1")
    (live["wt"] / "scratch.txt").unlink()
    result = repair.retire(MAINTAINER, "demo-p1")
    assert result == {"retired": "demo-p1", "why": "landed", "exited": True, "worktree": "removed", "branch": "deleted"}
    assert bus.call("agent.get", id="demo-p1")["lifecycle"] == "retired" and "demo-p1" not in live["work"].roster
    assert git(live["main"], "branch", "--list", "maint/demo-p1") == ""


def test_retiring_a_worker_still_running_a_work_item_needs_why_and_closes_the_item(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), pane="w9:p1", worktree=str(live["wt"]), branch="maint/demo-p1")
    git(live["main"], "merge", "--ff-only", "-q", "maint/demo-p1")
    item = bus.call("work.add", effort="demo", piece="p1", text="Build p1.", lead="maintainer")
    bus.call("work.running", id=item["id"], worker="demo-p1")
    with pytest.raises(bus.Refused, match=rf"demo-p1 is running Work Queue item {item['id']} \(p1\), which never landed: pass why"):
        repair.retire(MAINTAINER, "demo-p1")
    assert bus.call("agent.get", id="demo-p1")["lifecycle"] != "retired"
    result = repair.retire(MAINTAINER, "demo-p1", why="found nothing to fix")
    assert result["retired"] == "demo-p1" and result["closed"] == [item["id"]]
    closed = bus.call("work.get", id=item["id"])
    assert closed["state"] == "closed" and closed["why"] == "demo-p1 retired without a land: found nothing to fix"


def test_retire_deletes_the_landed_branch_of_a_worker_re_attached_since_setup(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), pane="w9:p1", worktree=str(live["wt"]), branch="maint/demo-p1")
    # Re-attaching records mode "attached" on the Roster, which names no branch; the bus still has it from setup.
    live["work"].enlist("demo-p1", pane_id="w9:p1", cwd=str(live["wt"]), role="maintenance", mode="attached")
    git(live["main"], "merge", "--ff-only", "-q", "maint/demo-p1")
    assert repair.retire(MAINTAINER, "demo-p1")["branch"] == "deleted"
    assert git(live["main"], "branch", "--list", "maint/demo-p1") == ""


def test_retire_keeps_the_branch_of_a_released_worker_whose_work_is_not_on_main(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), pane="w9:p1", branch="maint/demo-p1")
    setup.end("demo-p1", "released", "released from the Roster")
    (live["wt"] / "scratch.txt").write_text("x")
    with pytest.raises(bus.Refused, match="uncommitted work .*scratch.txt"):
        repair.retire(MAINTAINER, "demo-p1")
    (live["wt"] / "scratch.txt").unlink()
    result = repair.retire(None, "demo-p1")
    assert result["why"] == "released" and result["branch"] == "kept: it has commits not on main"
    assert git(live["main"], "branch", "--list", "maint/demo-p1").strip() == "maint/demo-p1" and not live["wt"].exists()
    # A later worker resumes it: worktree-add checks out the existing branch, so the commits are all there.
    git(live["main"], "worktree", "add", "-q", str(live["wt"]), "maint/demo-p1")
    assert (live["wt"] / "CLAUDE.md").read_text() == "new rule"


def test_worker_diff_shows_the_overwatcher_what_would_land(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), branch="maint/demo-p1")
    seen = repair.worker_diff(OVERWATCH, "demo-p1")
    assert seen["branch"] == "maint/demo-p1" and seen["base"] == "main" and seen["commits"][0].endswith("docs: a rule")
    assert seen["head"] == git(live["wt"], "rev-parse", "HEAD") and seen["files"] == ["CLAUDE.md"]
    # The summary is the default: no diff, so a big branch still reads in one tool result.
    assert "CLAUDE.md" in seen["stat"] and "diff" not in seen and seen["uncommitted"] == []
    one = repair.worker_diff(OVERWATCH, "demo-p1", file="CLAUDE.md")
    assert one["file"] == "CLAUDE.md" and "+new rule" in one["diff"] and one["head"] == seen["head"]
    with pytest.raises(bus.Refused, match="a.txt is not changed on demo-p1's branch; its changed files are: CLAUDE.md"):
        repair.worker_diff(OVERWATCH, "demo-p1", file="a.txt")


def test_coord_repair_worker_diff_takes_the_same_file_option(live, monkeypatch, capsys):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), branch="maint/demo-p1")
    monkeypatch.setattr(repair, "caller", lambda: OVERWATCH)
    args = cli.parser().parse_args(["repair", "worker_diff", "demo-p1", "--file", "CLAUDE.md"])
    capsys.readouterr()
    args.fn(args)
    assert "+new rule" in json.loads(capsys.readouterr().out)["diff"]


WORKER = {"id": "demo-p1", "role": "maintenance", "effort": "maintenance:demo"}


def test_ready_check_gives_a_clean_rebased_worker_its_head_and_commits_to_paste(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    seen = repair.ready_check(WORKER)
    head = git(live["wt"], "rev-parse", "HEAD")
    assert seen["ready"] and seen["agent"] == "demo-p1" and seen["branch"] == "maint/demo-p1" and seen["head"] == head
    assert seen["base"] == "main" and seen["base_head"] == live["base"] and seen["commits"][0].endswith("docs: a rule")
    assert seen["report"].splitlines()[0] == f"Branch maint/demo-p1, head {head}, on main {live['base'][:12]}, worktree clean."
    assert repair.ready_check(MAINTAINER, "demo-p1")["head"] == head
    with pytest.raises(bus.Refused, match="may not check demo-p1's worktree"):
        repair.ready_check({"id": "coord-x", "role": "coordinator", "effort": "x"}, "demo-p1")
    with pytest.raises(bus.Refused, match="name the worker"):
        repair.ready_check(None)


def test_coord_repair_ready_check_checks_the_callers_own_worktree(live, monkeypatch, capsys):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    monkeypatch.setattr(repair, "caller", lambda: WORKER)
    args = cli.parser().parse_args(["repair", "ready_check"])
    capsys.readouterr()
    args.fn(args)
    assert json.loads(capsys.readouterr().out)["head"] == git(live["wt"], "rev-parse", "HEAD")


def test_ready_check_names_uncommitted_files_a_detached_head_and_a_main_that_moved(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    (live["wt"] / "rollout.md").write_text("x")
    with pytest.raises(bus.Refused, match="uncommitted files: rollout.md; commit them or drop them"):
        repair.ready_check(WORKER)
    (live["wt"] / "rollout.md").unlink()
    git(live["wt"], "checkout", "-q", "--detach")
    with pytest.raises(bus.Refused, match="detached head, not its branch"):
        repair.ready_check(WORKER)
    git(live["wt"], "checkout", "-q", "maint/demo-p1")
    (live["main"] / "b.txt").write_text("b")
    git(live["main"], "add", "b.txt")
    git(live["main"], "commit", "-q", "-m", "main moved")
    with pytest.raises(bus.Refused, match=r"not on top of local main \(.{12}\); rebase onto main"):
        repair.ready_check(WORKER)
    git(live["wt"], "rebase", "-q", "main")
    assert repair.ready_check(WORKER)["base_head"] == git(live["main"], "rev-parse", "HEAD")


def test_ready_check_and_land_say_a_worktree_is_mid_rebase(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    (live["main"] / "CLAUDE.md").write_text("main's rule")
    git(live["main"], "add", "CLAUDE.md")
    git(live["main"], "commit", "-q", "-m", "a clashing rule")
    with pytest.raises(subprocess.CalledProcessError):
        git(live["wt"], "rebase", "-q", "main")
    for check in (lambda: repair.ready_check(WORKER), lambda: system.land(str(live["wt"]))):
        with pytest.raises((bus.Refused, system.LandError)) as refused:
            check()
        why = str(refused.value)
        assert "is not ready to land: it is mid-rebase; finish it (git rebase --continue) or drop it (git rebase --abort)" in why
        assert "detached head" in why and "uncommitted files: CLAUDE.md" in why


def test_settle_gives_an_agent_whose_lead_stopped_a_new_lead_or_stops_it(dirs, monkeypatch):  # noqa: F811
    Effort.create("conv", "default")
    register(("overwatch", "overwatch", "", None), ("coord-conv", "coordinator", "conv", "overwatch"), ("conv-api", "repo", "conv", "coord-conv", "w2:p1"))
    with pytest.raises(bus.Refused, match="lead coord-conv is running; nothing to settle"):
        repair.settle(None, "conv-api")
    with pytest.raises(bus.Refused, match="only the Overwatcher or Sean settles"):
        repair.settle(MAINTAINER, "conv-api")
    bus.call("agent.state", id="coord-conv", to="stopping")
    bus.call("agent.state", id="coord-conv", to="stopped")
    assert repair.settle(OVERWATCH, "conv-api") == {"settled": "conv-api", "lead": "overwatch", "was": "coord-conv"}
    assert bus.call("agent.get", id="conv-api")["lead"] == "overwatch"
    register(("conv-web", "repo", "conv", "coord-conv", "w2:p2"))
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    assert repair.settle(OVERWATCH, "conv-web", action="stop")["stopped"]
    assert bus.call("agent.get", id="conv-web")["lifecycle"] == "stopped"


def test_effort_check_finds_and_restores_what_the_bus_and_roster_disagree_on(dirs):  # noqa: F811
    conv = Effort.create("conv", "default")
    register(("coord-conv", "coordinator", "conv", "overwatch", "w1:p7"), ("conv-api", "repo", "conv", "coord-conv", "w2:p1"),
             ("conv-old", "repo", "conv", "coord-conv", "w2:p3"))
    bus.call("agent.state", id="conv-old", to="released")
    conv.enlist("conv-old", pane_id="w2:p3", role="dev")
    conv.update_settings(coordinator_pane="w1:p1")
    checked = repair.effort_check(None, "conv")
    assert not checked["ok"] and checked["problems"] == [
        "conv-old is released but still on the Roster", "conv-api is running for this Effort but missing from its Roster",
        "its settings say the Coordinator is in w1:p1, the bus has w1:p7"]
    with pytest.raises(bus.Refused, match="a Coordinator checks only its own Effort"):
        repair.effort_check({"id": "coord-x", "role": "coordinator", "effort": "x"}, "conv")
    restored = repair.effort_check({"id": "coord-conv", "role": "coordinator", "effort": "conv"}, "conv", restore=True)
    assert len(restored["fixed"]) == 3 and repair.effort_check(None, "conv")["ok"]
    assert conv.roster["conv-api"]["pane_id"] == "w2:p1" and conv.roster["conv-api"]["role"] == "dev" and "conv-old" not in conv.roster
    conv.enlist("conv-new", pane_id="w2:p4", role="dev")
    conv.enlist("conv-reaped", pane_id="w2:p5", role="dev", session="s5")
    bus.write(["herdr"], {"at": 0, "agents": [{"pane_id": "w2:p4", "agent_status": "idle"}]})
    assert repair.effort_check(None, "conv", restore=True)["problems"] == [
        "conv-new is on the Roster and running but unknown to the bus (adopt conv-new)",
        "conv-reaped is on the Roster but neither on the bus nor running; resume it with tell, or release it"]
    assert "conv-reaped" in conv.roster


def test_effort_check_imports_state_the_bus_lost_from_its_legacy_files(dirs):  # noqa: F811
    kept = bus.DIR / "legacy" / "maintenance" / "gone"
    kept.mkdir(parents=True)
    (kept / "effort.json").write_text(json.dumps({"slug": "gone", "kind": "maintenance"}))
    (kept / "journal.jsonl").write_text(json.dumps({"at": "2026-10-31T00:00:00+00:00", "event": "created"}) + "\n")
    checked = repair.effort_check(None, "maintenance:gone", restore=True)
    assert checked["fixed"] == [f"state imported from {kept}"]
    assert bus.read(["maintenance", "gone", "settings", "kind"]) == "maintenance"
    with pytest.raises(bus.Refused, match="no Effort maintenance:none on the bus"):
        repair.effort_check(None, "maintenance:none")


def test_an_instruction_is_verified_as_the_overwatchers_and_only_it_or_sean_may_give_one():
    tokens = register(("overwatch", "overwatch", "", None), ("maintainer", "maintainer", "", "overwatch"), ("bus-p1", "maintenance", "maintenance:bus", "maintainer"))
    sent = bus.get().call("instruct", auth=(tokens["overwatch"], None), to="bus-p1", text="stop and rebase")
    assert sent["type"] == "instruction" and sent["verified"] and sent["from"] == "overwatch"
    assert inbox("bus-p1")[-1] == "INSTRUCTION from the Overwatcher, verified by the bus: stop and rebase"
    with pytest.raises(bus.Refused, match="only the Overwatcher or Sean gives an instruction"):
        bus.get().call("instruct", auth=(tokens["maintainer"], None), to="bus-p1", text="x")
    with pytest.raises(bus.Refused, match="an instruction carries the Overwatcher's token or comes from Sean's Web Page"):
        bus.get().call("instruct", auth=(None, None), to="bus-p1", text="x")
    assert bus.get().call("instruct", auth=(None, None), to="bus-p1", text="x", sean=True)["from"] == "sean"


def test_paused_shows_the_system_and_every_paused_or_stopped_effort(dirs):  # noqa: F811
    Effort.create("conv", "default")
    Effort.create("api", "default").update_settings(stopped="2026-11-01T00:00:00+00:00")
    assert bus.call("pause.show") == {"system": None, "efforts": {"api": {"stopped": "2026-11-01T00:00:00+00:00"}}}
    bus.call("pause", effort="conv")
    bus.call("pause")
    shown = bus.call("pause.show")
    assert shown["system"]["by"] == "sean" and set(shown["efforts"]) == {"api", "conv"} and shown["efforts"]["conv"]["paused"]


def test_the_repair_tools_are_bus_mcp_tools_run_as_the_caller(dirs, snap):  # noqa: F811
    tokens = register(("overwatch", "overwatch", "", None), ("maintainer", "maintainer", "", "overwatch"))
    server = busserver.make(0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        def mcp(method, params=None, token=tokens["overwatch"]):
            body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}).encode()
            request = urllib.request.Request(f"http://127.0.0.1:{server.server_address[1]}/mcp", data=body, method="POST",
                                             headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
            with urllib.request.urlopen(request, timeout=10) as reply:
                return json.loads(reply.read())["result"]
        names = {t["name"] for t in mcp("tools/list")["tools"]}
        assert {"agents_check", "adopt", "retire", "settle", "effort_check", "worker_diff", "ready_check", "instruct", "pause.show"} <= names
        assert json.loads(mcp("tools/call", {"name": "agents_check", "arguments": {}})["content"][0]["text"]) == []
        refused = mcp("tools/call", {"name": "settle", "arguments": {"agent": "overwatch"}}, token=tokens["maintainer"])
        assert refused["isError"] and "only the Overwatcher or Sean settles" in refused["content"][0]["text"]
    finally:
        server.shutdown()
        server.server_close()


def test_the_architect_page_is_covered_like_the_harness_page(dirs):  # noqa: F811
    page = Effort.architect()
    page.enlist("architect", pane_id="w5:p1", role="architect")
    register(("overwatch", "overwatch", "", None))
    assert repair.effort_check(OVERWATCH, "architect:")["problems"] == [
        "architect is on the Roster but neither on the bus nor running; resume it with tell, or release it"]
    bus.call("pause", effort="architect:")
    assert "architect:" in bus.call("pause.show")["efforts"]
