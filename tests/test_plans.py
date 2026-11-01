import argparse
import importlib.util
import io
import json
import time
from pathlib import Path

import pytest

from conftest import with_tools
from coordinator import agents, bus, cli, herdr, messages, outbox, plans, system, web
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401

ROOT = Path(__file__).parent.parent


def full_plan(slug="reaper"):
    plan = plans.read(slug)
    plan.update(
        problem="Idle Sessions hold memory.", behavior="Idle Sessions exit on their own and come back when needed.",
        failures=["A busy Session is never reaped"], constraints=["Herdr restores panes without their env"], non_goals=["Reaping Sean's own Sessions"],
        designs=[{"title": "Reaper status mockup", "url": "https://claude.ai/artifact/abc"}],
        pieces=[
            {"id": "p1", "title": "Resume reaped agents", "kind": "system", "delivers": "tell resumes a reaped agent."},
            {"id": "p2", "title": "Reaper script", "kind": "repo", "repo": "common-skills", "delivers": "Idle Sessions exit after an hour."},
        ],
    )
    plans.write(slug, plan)
    return plan


@pytest.fixture
def world(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(web, "tailscale_name", lambda: "mini.tail1.ts.net")
    own = Effort.create("ow", "default")
    monkeypatch.setattr(Effort, "overwatch", classmethod(lambda cls: own))
    monkeypatch.setenv("HERDR_WORKSPACE_ID", "w1")
    state = {"agents": {}, "sent": [], "prompts": [], "tabs": [], "started": [], "panes": set()}

    def start(name, pane, kind, args):
        state["started"].append((name, pane, args))
        state["agents"][pane] = {"pane_id": pane, "agent_session": {"value": "s-plan"}}

    def create_tab(workspace, cwd, label, env):
        pane = f"w1:p{len(state['tabs']) + 9}"
        state["tabs"].append((workspace, label, env))
        state["panes"].add(pane)
        return f"w1:t{len(state['tabs'])}", pane

    def call(*args):
        if args[:2] == ("pane", "get") and args[2] in state["panes"]:
            return {"pane": {"pane_id": args[2]}}
        raise herdr.HerdrError(f"no {args}")

    monkeypatch.setattr(herdr, "start_agent", start)
    monkeypatch.setattr(herdr, "create_tab", create_tab)
    monkeypatch.setattr(herdr, "call", call)
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: state["agents"].get(p))
    monkeypatch.setattr(herdr, "prompt", lambda target, text: state["prompts"].append((target, text)))
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [], "tabs": []})
    monkeypatch.setattr(system, "overwatch_pane", lambda snap: "w0:p1")
    # Messages go through the bus, whose routing has its own tests; here they are recorded by agent ID.
    monkeypatch.setattr(messages, "send", lambda to, text, sean=False: state["sent"].append((to, text)) or {"sent": 1, "to": to})
    monkeypatch.setattr(messages, "brief", lambda agent, text: state["prompts"].append((agent, text)) or {"briefed": agent})
    return state


def run(capsys, action, **fields):
    cli.cmd_plan(argparse.Namespace(action=action, **fields))
    return json.loads(capsys.readouterr().out)


def test_plan_data_is_validated_and_handoff_needs_a_complete_plan(world):
    plan = plans.create("reaper", "Idle Session reaper")
    assert plans.problems(plan) == [] and "at least one piece" in plans.ready(plan)[0]
    plan["pieces"] = [{"id": "p1", "kind": "repo", "title": "x", "delivers": "y"}, {"id": "p1", "kind": "other"}]
    found = plans.problems(plan)
    assert any("unique" in f for f in found) and any("names its target repo" in f for f in found) and any("system or repo" in f for f in found)
    with pytest.raises(plans.PlanError, match="already exists"):
        plans.create("reaper", "again")


def test_new_opens_a_planner_tab_with_its_remote_control_name_and_brief(world, capsys):
    result = run(capsys, "new", slug="reaper", title="Idle Session reaper", brief="Reap idle sessions after an hour.")
    workspace, label, env = world["tabs"][0]
    assert (workspace, label, env) == ("w1", "plan:reaper", {"COORD_PLAN": "reaper"})
    name, pane, args = world["started"][0]
    assert name == "planner-reaper" and args[args.index("--remote-control") + 1] == "planner-reaper" and args[args.index("--model") + 1] == "opus"
    assert result["remote_control"] == "planner-reaper" and plans.session("reaper")["session_id"] == "s-plan"
    brief = world["prompts"][0][1]
    # The opening message is the Task alone; the role file comes from the start hooks (roles.py).
    assert brief.startswith("Your Plan is reaper") and "Reap idle sessions after an hour." in brief and "Planning Agent" not in brief
    # Failure f3: a Planner still starting was raised as exited; it is set up before it launches, and starting never counts as exited.
    assert bus.call("failures") == [] and bus.call("agent.get", id="planner-reaper")["lifecycle"] == "running"


def test_questions_answers_and_lessons_go_both_ways(world, capsys):
    run(capsys, "new", slug="reaper", title="t", brief=None)
    asked = run(capsys, "ask", slug="reaper", text="Does tell resume reaped agents?")
    assert asked["asked"] == "q1" and world["sent"][-1][0] == "overwatch"
    assert world["sent"][-1][1].startswith("PLAN>OW: planner-reaper: q1: Does tell")
    run(capsys, "answer", slug="reaper", qid="q1", text="Not yet; plan it as a system piece.")
    assert world["sent"][-1] == ("planner-reaper", "OW>PLAN: q1: Not yet; plan it as a system piece.")
    assert plans.read("reaper")["questions"][0]["answer"].startswith("Not yet")
    del world["agents"]["w1:p9"]
    lesson = run(capsys, "lesson", slug="reaper", text="Herdr drops env on restore.")
    assert lesson["note"] == "the Planner sees it when resumed" and plans.read("reaper")["lessons"][0]["text"] == "Herdr drops env on restore."
    run(capsys, "answer", slug="reaper", qid="q1", text="Also check the role hook.")
    assert world["started"][-1][1] == "w1:p9" and world["started"][-1][2][world["started"][-1][2].index("--resume") + 1] == "s-plan" and len(world["tabs"]) == 1


def test_handoff_tells_the_overwatcher_and_queues_exit_after_the_turn(world, capsys, monkeypatch):
    run(capsys, "new", slug="reaper", title="t", brief=None)
    plans.ask("reaper", "open one")
    with pytest.raises(SystemExit, match="open questions must be answered first: q1"):
        run(capsys, "handoff", slug="reaper")
    plans.answer("reaper", "q1", "done")
    full_plan()
    with pytest.raises(SystemExit, match="Plan reaper is not accepted: the Architect has not reviewed this Plan"):
        run(capsys, "handoff", slug="reaper")
    plans.review("reaper", "accepted", "fits the design")
    # Its Session is up and claimed, as the SessionStart hook does.
    bus.call("agent.state", id="planner-reaper", to="starting")
    bus.call("agent.state", id="planner-reaper", to="running")
    result = run(capsys, "handoff", slug="reaper")
    assert (result["system"], result["repo"]) == (1, 1) and plans.read("reaper")["status"] == "handed-off"
    assert world["sent"][-1][1].startswith("PLAN>OW: planner-reaper: handoff: 1 system, 1 repo pieces")
    status = {"now": "working"}
    typed = []
    monkeypatch.setattr(agents, "status", lambda pane: status["now"])
    monkeypatch.setattr(agents, "at_prompt", lambda pane: True)
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: typed.append(text))
    monkeypatch.setattr(herdr, "agents", lambda: list(world["agents"].values()))
    assert outbox.step() == {} and typed == []
    status["now"] = "done"
    assert outbox.step() == {"w1:p9": ["/exit"]} and outbox.pending() == {}
    # Its exit was asked for: the bus has it stopping, and settles it as stopped once Herdr shows its pane empty.
    assert bus.call("agent.get", id="planner-reaper")["lifecycle"] == "stopping"
    world["agents"].pop("w1:p9")
    from coordinator import lifecycle, mirror
    mirror.refresh()
    assert lifecycle.step(time.time()) == ["planner-reaper"]
    assert bus.call("agent.get", id="planner-reaper")["lifecycle"] == "stopped"


def test_route_sends_system_pieces_to_the_maintainer_and_repo_pieces_as_orders(world, capsys, monkeypatch):
    plans.create("reaper", "t")
    full_plan()
    plans.review("reaper", "accepted", "fits the design")
    plans.handoff("reaper")
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    with pytest.raises(SystemExit, match="repo piece"):
        run(capsys, "route", slug="reaper", piece="p2", to="maintainer")
    run(capsys, "route", slug="reaper", piece="p1", to="maintainer")
    target, text = world["sent"][-1]
    assert target == "maintainer" and "Resume reaped agents" in text and "Idle Sessions hold memory." in text
    assert "What it delivers" in text and "work out the implementation yourself" in text and "Herdr restores panes without their env" in text
    assert "Reaper status mockup: https://claude.ai/artifact/abc" in text
    assert plans.read("reaper")["status"] == "executing"
    # The routed piece waits in the Maintainer's Work Queue, word for word, and the message names it.
    [item] = bus.call("work.list", lead="maintainer")
    assert (item["id"], item["effort"], item["piece"], item["state"], item["priority"]) == ("k1", "maintenance:reaper", "p1", "queued", "other")
    assert item["text"] in text and "k1 in your Work Queue" in text and "mcp__bus__work_start" in text
    run(capsys, "route", slug="reaper", piece="p1", to="maintainer")
    assert len(bus.call("work.list", lead="maintainer")) == 1
    existing = Effort.create("ops", "default")
    told = []
    monkeypatch.setattr(system, "tell_coordinator", lambda slug, text: told.append((slug, text)) or {"told": text})
    run(capsys, "route", slug="reaper", piece="p2", to="ops")
    assert "Reaper script" in (existing.dir / "orders.md").read_text() and told[0][0] == "ops"
    launched = []
    monkeypatch.setattr(cli, "cmd_launch", lambda args: launched.append(args.slug))
    run(capsys, "route", slug="reaper", piece="p2", to="new:reaper-script")
    assert launched == ["reaper-script"] and "in repo common-skills" in (Effort("reaper-script").dir / "orders.md").read_text()
    assert plans.read("reaper")["pieces"][1]["routed_to"] == "new:reaper-script"


def test_web_page_renders_plans_from_their_data(world):
    plans.create("reaper", "Idle Session reaper")
    full_plan()
    html = web._plan(dict(web.plan_data())["reaper"])
    assert "Idle Session reaper" in html and "p2: Reaper script" in html and "repo · common-skills" in html and "A busy Session is never reaped" in html
    assert "How Sean wants it to work" in html and "When things go wrong" in html and "Sean's constraints" in html and "Non-goals" in html
    assert "Herdr restores panes without their env" in html and "Approach" not in html
    assert '<a href="https://claude.ai/artifact/abc" target="_blank" rel="noopener">Reaper status mockup</a>' in html
    plan = plans.read("reaper")
    plan["pieces"] = "broken"
    plans.write("reaper", plan)
    assert dict(web.plan_data())["reaper"] is None
    page = web.render([], "csrf")
    assert "being edited" in page[page.index('id="b-p-reaper"'):]


def load_guard(monkeypatch, root):
    spec = importlib.util.spec_from_file_location("guard", ROOT / ".claude" / "hooks" / "guard.py")
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    monkeypatch.setattr(guard, "ROOT", root)
    return guard


def verdict(guard, capsys, tool, **tool_input):
    try:
        guard.guard({"session_id": "s1", "tool_name": tool, "tool_input": tool_input}, "planner")
    except SystemExit:
        pass
    out = capsys.readouterr().out
    return "deny" if out else "allow"


def test_guard_lets_a_planner_only_read_and_write_its_plan(tmp_path, monkeypatch, capsys):
    guard = load_guard(monkeypatch, tmp_path)
    monkeypatch.setenv("COORD_PLAN", "reaper")
    plan_dir = tmp_path / "tmp" / "plans" / "reaper"
    assert verdict(guard, capsys, "Write", file_path=str(plan_dir / "plan.json"), content='{"title": "t"}') == "allow"
    assert verdict(guard, capsys, "Edit", file_path=str(plan_dir / "notes.md")) == "allow"
    for name in ("mockups/home.html", "mockups/site.css", "app.js", "data.json", "logo.svg", "shot.png"):
        assert verdict(guard, capsys, "Write", file_path=str(plan_dir / name)) == "allow", name
    for name in ("session.json", "log.jsonl", "run.sh", "../other/x.html"):
        assert verdict(guard, capsys, "Write", file_path=str(plan_dir / name)) == "deny", name
    for action in ("publish", "read", "quickstart", "open", "list"):
        assert verdict(guard, capsys, "Artifact", action=action, file_path=str(plan_dir / "mockups/home.html")) == "allow"
    assert verdict(guard, capsys, "Artifact", file_path=str(plan_dir / "a.html")) == "allow"
    for action in ("delete", "pin", "unpin"):
        assert verdict(guard, capsys, "Artifact", action=action, url="https://claude.ai/artifact/x") == "deny", action
    assert verdict(guard, capsys, "Skill", skill="artifact-design") == "allow"
    assert verdict(guard, capsys, "Skill", skill="git-workflow") == "deny"
    assert verdict(guard, capsys, "Write", file_path=str(tmp_path / "tmp" / "plans" / "other" / "plan.json")) == "deny"
    assert verdict(guard, capsys, "Edit", file_path=str(tmp_path / "src" / "x.py")) == "deny"
    for cmd in ("git -C ~/Development/repos/x log --oneline -5", "rg herdr src", "ls tmp/plans"):
        assert verdict(guard, capsys, "Bash", command=cmd) == "allow", cmd
    # No bus MCP connection on its record: it keeps the coord CLI rather than losing every action.
    assert verdict(guard, capsys, "Bash", command="mise run coord -- plan check reaper") == "allow"
    with_tools("planner-reaper", "planner", "plan:reaper")
    for cmd in ("git commit -m x", "rm -rf tmp", "cat a > b", "ls | xargs rm", "find . -delete", "mise run coord -- spawn x", "mise run coord -- plan check reaper", "echo $(rm x)"):
        assert verdict(guard, capsys, "Bash", command=cmd) == "deny", cmd


def test_a_planner_restored_without_its_env_is_still_a_planner(tmp_path):
    from test_hook import run_role_hook

    plans.update_session("reaper", session_id="s-plan")
    project, out = run_role_hook(tmp_path, "s-plan")
    hooks = project / "tmp" / "hooks"
    assert (hooks / "s-plan.role").read_text().strip() == "planner" and (hooks / "s-plan.plan").read_text().strip() == "reaper"
    assert "Planning Agent for Plan \"reaper\"" in out and "export COORD_PLAN=reaper" in (tmp_path / "env").read_text()
    assert not (project / "tmp" / "keep").exists(), "nothing reads keep files since the LaunchAgent's Reaper went"


def test_guidance_reaches_the_overwatcher_and_its_reply_reaches_the_planner(world, capsys):
    run(capsys, "new", slug="reaper", title="t", brief=None)
    run(capsys, "guidance", slug="reaper", text="Every Plan lists its risks first.")
    assert world["sent"][-1] == ("overwatch", "PLAN>OW: planner-reaper: guidance for every Planner, Sean's words: Every Plan lists its risks first.")
    run(capsys, "tell", slug="reaper", text="Landed in roles/planner.md.")
    assert world["sent"][-1] == ("planner-reaper", "OW>PLAN: Landed in roles/planner.md.")


def test_land_tells_running_planners_what_to_reread(world, capsys, monkeypatch):
    run(capsys, "new", slug="reaper", title="t", brief=None)
    plans.create("idle", "t")
    from conftest import approved_as
    approved_as(monkeypatch)
    monkeypatch.setattr(system, "land", lambda cwd, since=None, head=None, role=None, commits=None: {"changed": ["roles/planner.md", ".claude/hooks/guard.py"], "commits": ["abc docs: risks first"]})
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p2", cwd="/m")
    cli.cmd_land(argparse.Namespace(effort="ow", agent="maintainer", head="abc"))
    result = json.loads(capsys.readouterr().out)
    assert result["told"] == ["planner-reaper"]
    text = bus.call("inbox", id="planner-reaper")[0]["text"]
    assert text.startswith("System update landed: docs: risks first.") and "Re-read now: roles/planner.md." in text and "Hooks and settings are already live" in text


def test_every_plan_command_prints_the_plans_web_page_link_and_the_anchor_exists(world, capsys, monkeypatch):
    link = "https://mini.tail1.ts.net:8443/#b-p-reaper"
    assert run(capsys, "new", slug="reaper", title="Idle Session reaper", brief=None)["link"] == link
    for action, fields in (("check", {}), ("ask", {"text": "q?"}), ("answer", {"qid": "q1", "text": "a"}), ("lesson", {"text": "l"}),
                           ("guidance", {"text": "g"}), ("tell", {"text": "t"})):
        assert run(capsys, action, slug="reaper", **fields)["link"] == link, action
    assert run(capsys, "list")[0]["link"] == link
    full_plan()
    monkeypatch.setattr(cli, "planner_live", lambda slug: None)
    assert run(capsys, "review", slug="reaper", verdict="accepted", note="fits")["link"] == link
    assert run(capsys, "handoff", slug="reaper")["link"] == link
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    assert run(capsys, "route", slug="reaper", piece="p1", to="maintainer")["link"] == link
    assert run(capsys, "done", slug="reaper")["link"] == link
    efforts = [{"slug": "conv", "agents": [], "pending": {}, "resolved": [], "coordinator": "idle"}]
    page = web.render(efforts, "csrf")
    assert 'id="b-p-reaper"' in page and 'id="b-e-conv"' in page


def test_coordinators_get_their_effort_card_link(world, capsys, monkeypatch):
    Effort.create("conv", "default")
    cli.cmd_link(argparse.Namespace(effort="conv", plan=None))
    assert json.loads(capsys.readouterr().out)["link"] == "https://mini.tail1.ts.net:8443/#b-e-conv"
    cli.cmd_report_set(argparse.Namespace(effort="conv", state="working", summary="s", link=None, fact=None, drop=None))
    assert json.loads(capsys.readouterr().out)["link"].endswith("#b-e-conv")
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    assert web.plan_link("reaper") == "http://127.0.0.1:8787/#b-p-reaper"


def test_a_plan_in_the_old_shape_reads_as_a_brief_prd(world):
    plans.create("old", "t")
    path = plans.folder("old") / "plan.json"
    old = json.loads(path.read_text())
    old.pop("behavior")
    old.update(goals=["Free memory"], design="Poll Herdr.", risks=["Reaping a busy Session"],
               pieces=[{"id": "p1", "title": "x", "kind": "system", "detail": "y"}])
    path.write_text(json.dumps(old))
    plan = plans.read("old")
    assert (plan["behavior"], plan["approach"], plan["details"], plan["limitations"]) == ("- Free memory", "Poll Herdr.", ["Risk: Reaping a busy Session"], [])
    assert plan["pieces"][0]["delivers"] == "y" and plan["designs"] == [] and plans.problems(plan) == []
    plan["designs"] = [{"title": "x", "url": "javascript:alert(1)"}]
    assert any("https url" in p for p in plans.problems(plan))


def test_plans_over_the_hard_cap_cannot_be_handed_off(world, capsys):
    plans.create("long", "t")
    plan = plans.read("long")
    plan.update(problem="\n".join(f"- Point {i}." for i in range(7)), behavior="- Short.", approach=" ".join(["word"] * 25),
                details=["One thing. Another thing."], pieces=[{"id": "p1", "title": "t", "kind": "system", "delivers": "y\nz"}])
    plans.write("long", plan)
    found = plans.too_long(plans.read("long"))
    assert "problem has 7 bullets, cut 2 to fit 5" in found
    assert 'approach bullet 1 ("word word word word word ...") has 25 words, cut 5 to fit 20' in found
    assert any(c.startswith("details bullet 1") and "more than one sentence" in c for c in found)
    assert "piece p1: delivers is more than one line, make it one" in found
    assert run(capsys, "check", slug="long")["too_long"] == found and plans.problems(plans.read("long")) == []
    assert "Too long: problem has 7 bullets" in web._plan(plans.read("long"))
    with pytest.raises(plans.PlanError, match="too long: problem has 7 bullets"):
        plans.handoff("long")
    plans.create("reaper", "t")
    full_plan()
    assert plans.too_long(plans.read("reaper")) == []


def test_bullets_are_split_and_counted_like_sean_reads_them():
    plan = {"behavior": "1. Agents report e.g. state.\n2) Ends at v1.2 cleanly.\n\n* Third.", "limitations": ["- One.", "Two"]}
    assert plans.bullets(plan, "behavior") == ["Agents report e.g. state.", "Ends at v1.2 cleanly.", "Third."]
    assert plans.bullets(plan, "limitations") == ["One.", "Two"] and plans.too_long(plan) == []
    assert plans.bullets({"details": 3}, "details") == []


# The newest Plan Sean found way too verbose (message-bus), cut to its over-cap parts; it passed the old soft cap.
VERBOSE = {
    "problem": "Agents message by typing into each other's panes and system state is spread across many files, so agents and the Web Page drift out of sync.",
    "behavior": "The bus is the one authority on the whole system's state, including who runs where: every agent reports to it, it forwards each change to the right agent automatically, and the system can shut down and come back with agents resuming work.",
    "approach": "1. The web server holds the bus state in memory, locked on every update, written to a file on every change, and read at startup.",
    "details": ["Each agent's identity (its ID, Session id, Herdr pane, role, and Effort) is recorded once and never changes, and its MCP connection carries an ID given at launch."],
    "pieces": [{"id": "p1", "title": "t", "kind": "system", "delivers": "All system state lives in the bus, saved on every change and reloaded at startup."}],
}


def reason(guard, capsys, tool, **tool_input):
    try:
        guard.guard({"session_id": "s1", "tool_name": tool, "tool_input": tool_input}, "planner")
    except SystemExit:
        pass
    out = capsys.readouterr().out
    return json.loads(out)["hookSpecificOutput"]["permissionDecisionReason"] if out else ""


def test_the_guard_refuses_a_planner_save_over_the_cap(tmp_path, monkeypatch, capsys):
    guard = load_guard(monkeypatch, tmp_path)
    monkeypatch.setenv("COORD_PLAN", "reaper")
    path = tmp_path / "tmp" / "plans" / "reaper" / "plan.json"
    path.parent.mkdir(parents=True)
    why = reason(guard, capsys, "Write", file_path=str(path), content=json.dumps(VERBOSE))
    assert why.startswith("Plan over the hard cap") and "nothing was saved" in why and why.count("words, cut") == 4
    assert 'behavior bullet 1 ("The bus is the one ...") has 42 words, cut 22 to fit 20' in why
    assert "valid JSON" in reason(guard, capsys, "Write", file_path=str(path), content="{not json")
    short = {"problem": "Agents and the Web Page drift out of sync.", "behavior": "- One bus holds all state.\n- Agents resume after a restart.",
             "constraints": ["Agent identity never changes."], "pieces": VERBOSE["pieces"]}
    assert reason(guard, capsys, "Write", file_path=str(path), content=json.dumps(short)) == ""
    path.write_text(json.dumps(short, indent=2))
    assert reason(guard, capsys, "Edit", file_path=str(path), old_string="One bus holds all state.", new_string="One bus holds it.") == ""
    assert "behavior bullet 1" in reason(guard, capsys, "Edit", file_path=str(path), old_string="One bus holds all state.", new_string="It holds it. It saves it.")
    assert "has 30 words" in reason(guard, capsys, "Edit", file_path=str(path), old_string="Agent identity never changes.", new_string="x " * 30)
    assert reason(guard, capsys, "Edit", file_path=str(path), old_string="not in the file", new_string="x " * 30) == ""


def test_a_saved_plan_over_the_cap_still_loads_and_shows(world):
    plans.create("old", "t")
    plans.write("old", {**plans.read("old"), **VERBOSE})
    plan = plans.read("old")
    assert plan["behavior"] == VERBOSE["behavior"] and plans.problems(plan) == []
    assert "Too long: behavior bullet 1" in web._plan(plan)


def test_only_a_plan_the_architect_accepted_as_it_stands_is_handed_off_or_routed(world, capsys, monkeypatch):
    plans.create("reaper", "t")
    full_plan()
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    with pytest.raises(SystemExit, match="not accepted: the Architect has not reviewed this Plan"):
        run(capsys, "route", slug="reaper", piece="p1", to="maintainer")
    assert run(capsys, "check", slug="reaper")["architect"]["state"] == "unreviewed"
    assert any("not accepted" in b for b in run(capsys, "check", slug="reaper")["handoff_blockers"])
    plans.review("reaper", "changes", "a second way to end a Session")
    with pytest.raises(plans.PlanError, match="asked for changes in review v1: a second way to end a Session"):
        plans.handoff("reaper")
    plans.review("reaper", "accepted", "now one way")
    assert run(capsys, "check", slug="reaper")["handoff_blockers"] == []
    # A Plan edited after it was accepted needs a new review; bookkeeping (status, routing, lessons) never counts as an edit.
    plan = plans.read("reaper")
    plan["behavior"] = "Idle Sessions exit on their own, never twice."
    plans.write("reaper", plan)
    with pytest.raises(plans.PlanError, match="changed after the Architect accepted it in review v2"):
        plans.handoff("reaper")
    plans.review("reaper", "accepted", "still fits")
    plans.handoff("reaper")
    assert plans.history("reaper")[-1] == {**plans.history("reaper")[-1], "event": "handed-off", "review": "v3"}
    plans.add_lesson("reaper", "learned")
    run(capsys, "route", slug="reaper", piece="p1", to="maintainer")
    assert plans.gate("reaper", plans.read("reaper"))["state"] == "accepted"


def test_plans_handed_off_before_the_gate_go_on_without_a_review(world, capsys, monkeypatch):
    plans.create("reaper", "t")
    full_plan()
    # As every live Plan's bus log holds: handed off with no review named.
    plans.log("reaper", "handed-off")
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    run(capsys, "route", slug="reaper", piece="p1", to="maintainer")
    assert plans.gate("reaper", plans.read("reaper"))["state"] == "grandfathered"
    # A handoff through the gate names its review, so it can never pass as one from before.
    plans.create("idle", "t")
    full_plan("idle")
    plans.review("idle", "accepted", "fits")
    plans.handoff("idle")
    plan = plans.read("idle")
    plan["problem"] = "Something else."
    plans.write("idle", plan)
    assert plans.gate("idle", plan)["state"] == "changed"


def test_only_the_architect_reviews_and_the_planner_hears_the_verdict(world, capsys, monkeypatch):
    from coordinator import identity
    from coordinator.effort import Effort as E
    plans.create("reaper", "t")
    full_plan()
    digest = __import__("coordinator.plangate", fromlist=["digest"]).digest(plans.read("reaper"))
    planner = identity.launch("planner-reaper", "planner", "plan:reaper", "overwatch")["token"]
    with pytest.raises(bus.Refused, match="only the Architect reviews a Plan"):
        bus.call("plan.review", slug="reaper", verdict="accepted", note="mine", digest=digest, auth=(planner, None))
    architect = identity.launch("architect", "architect", "architect:", "overwatch")["token"]
    with pytest.raises(bus.Refused, match="a verdict is accepted or changes"):
        bus.call("plan.review", slug="reaper", verdict="ok", note="x", digest=digest, auth=(architect, None))
    with pytest.raises(bus.Refused, match="says why"):
        bus.call("plan.review", slug="reaper", verdict="accepted", note=" ", digest=digest, auth=(architect, None))
    assert bus.call("plan.review", slug="reaper", verdict="changes", note="x", digest=digest, auth=(architect, None))["by"] == "architect"
    monkeypatch.setattr(cli, "planner_live", lambda slug: {"pane_id": "w1:p9"})
    result = run(capsys, "review", slug="reaper", verdict="accepted", note="fits the design")
    assert result["review"] == "v2" and world["sent"][-1] == ("planner-reaper", "The Architect's review v2 of Plan reaper: accepted: fits the design")
    assert E.architect().journal(1)[0]["event"] == "plan-reviewed" and plans.history("reaper")[-1]["event"] == "reviewed"
    with pytest.raises(SystemExit, match="a verdict is accepted or changes"):
        run(capsys, "review", slug="reaper", verdict="maybe", note="x")


def test_the_plans_page_shows_where_it_stands_with_the_architect_and_every_review(world):
    plans.create("reaper", "Idle Session reaper")
    full_plan()
    html = web._plan(dict(web.plan_data())["reaper"])
    assert "Not reviewed yet" in html and "Architect reviews" not in html
    plans.review("reaper", "changes", "two owners for one state")
    plans.review("reaper", "accepted", "one owner now")
    html = web._plan(dict(web.plan_data())["reaper"])
    assert "Accepted" in html and "accepted by the Architect in review v2: one owner now" in html
    assert html.index("v2: accepted") < html.index("v1: changes asked") and "two owners for one state" in html


def test_the_guard_refuses_a_planner_save_with_design_in_it(tmp_path, monkeypatch, capsys):
    guard = load_guard(monkeypatch, tmp_path)
    monkeypatch.setenv("COORD_PLAN", "reaper")
    path = tmp_path / "tmp" / "plans" / "reaper" / "plan.json"
    path.parent.mkdir(parents=True)
    plan = {"problem": "Idle Sessions hold memory.", "behavior": "Idle Sessions exit on their own.", "failures": ["A busy Session is never reaped."],
            "constraints": ["No LaunchAgent."], "non_goals": ["Sean's own Sessions."], "approach": "", "limitations": [],
            "pieces": [{"id": "p1", "title": "t", "kind": "system", "delivers": "Idle Sessions exit."}]}
    assert reason(guard, capsys, "Write", file_path=str(path), content=json.dumps(plan)) == ""
    why = reason(guard, capsys, "Write", file_path=str(path), content=json.dumps(
        {**plan, "approach": "A Reaper polls Herdr.", "details": ["Use a thread."], "schema": {}, "pieces": [{**plan["pieces"][0], "files": ["reaper.py"]}]}))
    assert why.startswith("A Plan states behavior only") and "nothing was saved" in why.lower()
    assert "approach (design is the Architect's)" in why and "details (design is the Architect's)" in why and "schema (not a Plan field)" in why
    assert "piece p1: files" in why and "limitations" not in why


def test_a_plan_with_design_in_it_is_not_handed_off_but_still_shows(world):
    plans.create("reaper", "t")
    assert set(plans.read("reaper")) >= {"failures", "constraints", "non_goals"} and "approach" not in plans.read("reaper")
    full_plan()
    assert plans.ready(plans.read("reaper")) == []
    plans.write("reaper", {**plans.read("reaper"), "approach": "Poll Herdr.", "limitations": ["Herdr is slow."]})
    plan = plans.read("reaper")
    assert plans.ready(plan) == ["not behavior: approach (design is the Architect's)", "not behavior: limitations (design is the Architect's)"]
    with pytest.raises(plans.PlanError, match="not behavior: approach"):
        plans.handoff("reaper")
    html = web._plan(plan)
    assert "Approach (older Plan)" in html and "Herdr is slow." in html
    orders = plans.orders("reaper", "p1")
    assert "## When things go wrong\n- A busy Session is never reaped" in orders and "## Approach (older Plan)\nPoll Herdr." in orders
    assert "## Non-goals\n- Reaping Sean's own Sessions" in orders and "the design is the Architect's, in DESIGN.md" in orders
