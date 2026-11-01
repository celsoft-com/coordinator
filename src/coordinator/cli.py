import argparse
from datetime import datetime
import json
import os
import re
import subprocess
from pathlib import Path

from coordinator import agents, architect, bus, ending, messages, contract, drift, gate, harness, herdr, hook, identity, install, setup, issues, launch, limits, llm, outbox, plans, throttle, quality, readiness, recall, runs, screen, system, watch, web, workqueue
from coordinator.setup import git_root, main_checkout, open_checkout  # noqa: F401  (re-exported for callers)
from coordinator.effort import ARCHETYPES, ARCHITECT_AGENT, ARCHITECT_TOKEN, HARNESS_TOKEN, REPORT_STATES, ROOT, Effort, agent_name, check_name, headline, now


def out(data) -> None:
    print(json.dumps(data, ensure_ascii=False, separators=(",", ":")) if not isinstance(data, str) else data)


def live_coordinator(effort: Effort) -> dict | None:
    name = agent_name("coord", effort.slug)
    pane = effort.settings.get("coordinator_pane")
    return next((a for a in herdr.agents() if a.get("name") == name or (pane and a["pane_id"] == pane)), None)


ADOPT = (
    "Take over these existing Sessions Sean started: {targets}. Do not create panes or agents for them. Run `attach {targets}`; it checks in with each. "
    "Draft orders.md from what they report (goal, each agent's part, done-when, open decisions), "
    "then show Sean the draft in a few bullets and ask what to tune."
)


def cmd_new(args):
    effort = Effort.create(args.slug, args.archetype)
    if args.adopt:
        effort.update_settings(adopt=args.adopt)
        args.brief = "\n\n".join(filter(None, [args.brief, ADOPT.format(targets=" ".join(args.adopt))]))
    out(f"created {effort.dir}")
    if not args.no_launch:
        cmd_launch(args)


def cmd_launch(args):
    effort = Effort.current(args.slug)
    name = agent_name("coord", effort.slug)
    if live := live_coordinator(effort):
        return out(f"{name} already running in {live['pane_id']}")
    workspace = getattr(args, "workspace", None) or os.environ.get("HERDR_WORKSPACE_ID")
    if not workspace:
        raise SystemExit("launch from a Session running inside Herdr")
    env = {"COORD_EFFORT": effort.slug, "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD": "1"}
    tab_id, pane_id = setup.tab(name, "coordinator", effort.slug, "overwatch", f"coord:{effort.slug}", env, workspace)
    me = identity.launch(name, "coordinator", effort.slug, "overwatch", cwd=str(ROOT))
    session = effort.settings.get("session_id")
    claude_args = [*launch.claude_args("coordinator", effort.slug, resume=session), "--permission-mode", "auto", "--add-dir", str(effort.lessons_file().parent),
                   "--settings", str(identity.settings(name, me)), *me["args"]]
    herdr.start_agent(name, pane_id, "claude", claude_args)
    agent = herdr.agent_by_pane(pane_id) or {}
    session = agent.get("agent_session", {}).get("value") or session
    effort.update_settings(coordinator_pane=pane_id, tab_id=tab_id, session_id=session, stopped=None)
    bus.call("agent.update", id=name, pane=pane_id, tab=tab_id)
    identity.claim(name, session)
    opening = args.brief or ("You were restarted; pick up where the Journal leaves off." if session else "Start up.")
    messages.brief(name, opening)
    effort.log("launched", pane_id=pane_id, resumed=bool(session), brief=args.brief)
    out(f"{name} running in {pane_id}; open it from the Claude app under Remote Control as {name}")


def cmd_stop(args):
    effort = Effort.current(args.slug)
    # Marked first, so nothing reads the exit as a crash: the Overwatcher's Watcher reports it as requested, and messages are refused until launch.
    effort.update_settings(stopped=now())
    live = live_coordinator(effort)
    name = agent_name("coord", effort.slug)
    if not live:
        ending.end(None, name, "stopped", "Sean stopped it; it was not running")
        effort.log("stopped", running=False)
        return out({"stopped": effort.slug, "was": "not running", "launch": f"coord launch {effort.slug}"})
    pane = live["pane_id"]
    if not agents.at_prompt(pane):
        outbox.queue(pane, "/exit")
        setup.end(name, "stopping", "Sean stopped it; /exit waits for its Dialog")
        effort.log("stopped", running=True, held=True)
        return out({"held": effort.slug, "pane": pane, "reason": "it is showing a Dialog; the web server's outbox job types /exit once it is back at its prompt"})
    ending.end(pane, name, "stopped", "Sean stopped it")
    effort.log("stopped", running=True, pane=pane)
    out({"stopped": effort.slug, "pane": pane, "launch": f"coord launch {effort.slug}"})




def planner_live(slug: str) -> dict | None:
    pane = plans.session(slug).get("pane_id")
    return herdr.agent_by_pane(pane) if pane else None


def start_planner(slug: str, resume: str | None = None, workspace: str | None = None) -> str:
    name, saved = plans.name(slug), plans.session(slug)
    pane = saved.get("pane_id")
    try:
        reuse = pane and not herdr.agent_by_pane(pane) and herdr.call("pane", "get", pane)
    except herdr.HerdrError:
        reuse = False
    if not reuse:
        workspace = workspace or os.environ.get("HERDR_WORKSPACE_ID")
        if not workspace:
            raise SystemExit("run from the Overwatcher's Session inside Herdr")
        # The tab is set up before the launch, so the exit check never sees this Planner starting in its old, empty pane.
        # The tab's env reaches every claude started in it, so a resume in the same pane keeps COORD_PLAN.
        tab_id, pane = setup.tab(name, "planner", f"plan:{slug}", "overwatch", f"plan:{slug}", {"COORD_PLAN": slug}, workspace)
        plans.update_session(slug, tab_id=tab_id)
    me = identity.launch(name, "planner", f"plan:{slug}", "overwatch", cwd=str(ROOT))
    args = [*launch.claude_args("planner", slug, resume=resume), "--permission-mode", "auto", "--settings", str(identity.settings(name, me)), *me["args"]]
    herdr.start_agent(name, pane, "claude", args)
    session = ((herdr.agent_by_pane(pane) or {}).get("agent_session") or {}).get("value") or resume
    plans.update_session(slug, pane_id=pane, session_id=session, name=name)
    bus.call("agent.update", id=name, pane=pane)
    identity.claim(name, session)
    return pane


def tell_planner(slug: str, text: str) -> dict:
    if not planner_live(slug):
        session = plans.session(slug).get("session_id")
        if not session:
            raise SystemExit(f"Plan {slug} has no Session to resume")
        start_planner(slug, resume=session)
        plans.log(slug, "resumed")
    return messages.send(plans.name(slug), plans.FROM_OW + text)


def tell_overwatcher(text: str) -> dict:
    return messages.send("overwatch", text)


def plan_link(slug: str) -> dict:
    return {"link": web.plan_link(slug)}


def cmd_plan(args):
    try:
        return PLAN_ACTIONS[args.action](args)
    except (plans.PlanError, bus.Refused) as e:
        raise SystemExit(str(e))


def plan_new(args):
    plan = plans.create(args.slug, args.title or args.slug)
    pane = start_planner(args.slug)
    opening = "\n\n".join(filter(None, [
        f"Your Plan is {args.slug}: {plan['title']}. Write it in tmp/plans/{args.slug}/plan.json; the bus MCP tool `mcp__bus__plan_check` validates it.",
        args.brief and f"Sean's opening words: {args.brief}",
    ]))
    messages.brief(plans.name(args.slug), opening)
    plans.log(args.slug, "opened", pane=pane)
    out({**plan_link(args.slug), "plan": args.slug, "pane": pane, "remote_control": plans.name(args.slug)})


def plan_resume(args):
    plans.read(args.slug)
    if live := planner_live(args.slug):
        return out({**plan_link(args.slug), "plan": args.slug, "running": live["pane_id"]})
    session = plans.session(args.slug).get("session_id")
    pane = start_planner(args.slug, resume=session)
    messages.brief(plans.name(args.slug), f"You were reopened. Re-read tmp/plans/{args.slug}/plan.json, including any new answers and lessons, then tell Sean where the Plan stands.")
    plans.log(args.slug, "resumed", pane=pane)
    out({**plan_link(args.slug), "plan": args.slug, "pane": pane, "remote_control": plans.name(args.slug), "resumed": bool(session)})


def plan_check(args):
    plan = plans.read(args.slug)
    standing = plans.gate(args.slug, plan)
    out({**plan_link(args.slug), "plan": args.slug, "problems": plans.problems(plan), "handoff_blockers": plans.blockers(args.slug, plan),
         "too_long": plans.too_long(plan), "architect": {"state": standing["state"], "why": standing["why"]}})


def plan_review(args):
    entry = plans.review(args.slug, args.verdict, args.note)
    Effort.architect().log("plan-reviewed", plan=args.slug, review=entry["id"], verdict=args.verdict, note=args.note)
    # The Planner hears the verdict from the bus itself; one that has exited reads it on the Plan's page when reopened.
    told = messages.send(plans.name(args.slug), f"The Architect's review {entry['id']} of Plan {args.slug}: {args.verdict}: {args.note}") \
        if planner_live(args.slug) else None
    out({**plan_link(args.slug), "reviewed": args.slug, "review": entry["id"], "verdict": args.verdict,
         **({"told": told} if told else {"note": "the Planner is not running; it sees the review on the Plan's page"})})


def plan_list(args):
    out([{"plan": s, "link": web.plan_link(s), "title": (p := plans.read(s))["title"], "status": p["status"], "running": bool(planner_live(s)),
          "open_questions": [q["id"] for q in p["questions"] if not q.get("answer")],
          "pieces": {x["id"]: x.get("routed_to") or x["kind"] for x in p["pieces"]}} for s in plans.all_slugs()])


def plan_ask(args):
    qid = plans.ask(args.slug, args.text)
    result = tell_overwatcher(f"{plans.TO_OW}{plans.name(args.slug)}: {qid}: {args.text}\nAnswer with `plan answer {args.slug} {qid} <answer>`.")
    out({**plan_link(args.slug), "asked": qid, **result})


def plan_answer(args):
    plans.answer(args.slug, args.qid, args.text)
    out({**plan_link(args.slug), "answered": args.qid, **tell_planner(args.slug, f"{args.qid}: {args.text}")})


def plan_lesson(args):
    plans.add_lesson(args.slug, args.text)
    told = tell_planner(args.slug, f"Lesson from execution: {args.text}\nIt is recorded in the Plan; revise the Plan if it changes the design.") if planner_live(args.slug) else None
    out({**plan_link(args.slug), "lesson": "recorded", **({"told": told} if told else {"note": "the Planner sees it when resumed"})})


def plan_guidance(args):
    plans.log(args.slug, "guidance", text=args.text)
    result = tell_overwatcher(f"{plans.TO_OW}{plans.name(args.slug)}: guidance for every Planner, Sean's words: {args.text}")
    out({**plan_link(args.slug), "sent": "guidance", **result})


def plan_tell(args):
    plans.log(args.slug, "told", text=args.text)
    out({**plan_link(args.slug), **tell_planner(args.slug, args.text)})


def plan_handoff(args):
    counts = plans.handoff(args.slug)
    # Sean approved it: from here the Planner may talk to the Overwatcher, who is told through the bus.
    bus.call("publish", type="plan", agent=plans.name(args.slug), about="approved",
             text=f"Plan {args.slug} approved and handed off: {counts['system']} system, {counts['repo']} repo pieces.")
    result = tell_overwatcher(f"{plans.TO_OW}{plans.name(args.slug)}: handoff: {counts['system']} system, {counts['repo']} repo pieces; `plan list` and tmp/plans/{args.slug}/plan.json")
    pane = plans.session(args.slug).get("pane_id")
    if pane:
        outbox.queue(pane, "/exit")
        # Its exit is asked for, so the bus settles it as stopped (lifecycle.step) rather than reading it as a crash.
        setup.end(plans.name(args.slug), "stopping", "Plan Handoff: /exit queued for when its turn ends")
    out({**plan_link(args.slug), "handed_off": args.slug, **counts, "overwatcher": result, "exit": "queued for when this turn ends" if pane else "no pane"})


def plan_route(args):
    plans.accepted(args.slug, plans.read(args.slug))
    piece = plans.piece(args.slug, args.piece)
    text = plans.orders(args.slug, args.piece)
    to = args.to
    if to == "maintainer":
        if piece["kind"] != "system":
            raise SystemExit(f"piece {args.piece} is a repo piece; route it to a Coordinator")
        effort = Effort.overwatch()
        revive(effort, "maintainer")
        work = Effort.open_maintenance(args.slug)
        work.log("routed", plan=args.slug, piece=args.piece, title=piece["title"])
        # The piece waits in the Maintainer's Work Queue on the bus, word for word, where a fresh Session and the Web Page find it.
        item = bus.call("work.add", lead="maintainer", effort=args.slug, piece=args.piece, text=text, priority=getattr(args, "priority", "other"))
        result = messages.send("maintainer", (
            f"Build this piece of Plan {args.slug}, then report ready to land. It is {item['id']} in your Work Queue "
            f"({item['priority']} priority, position {item['position']}): start it with `mcp__bus__work_start` when its turn comes. "
            f"It belongs to Maintenance Effort {args.slug}: keep its Status Report "
            f"and Hold current with `mcp__bus__report_set` and `mcp__bus__hold`, effort {args.slug}, as roles/maintainer.md says.\n\n{text}"
        ))
        result["work"] = item["id"]
    elif piece["kind"] != "repo":
        raise SystemExit(f"piece {args.piece} is a system piece; route it to the maintainer")
    elif to.startswith("new:"):
        slug = to[4:]
        effort = Effort.create(slug, "default")
        (effort.dir / "orders.md").write_text(text + "\n")
        cmd_launch(argparse.Namespace(slug=slug, effort=None, brief=f"Your Orders come from Plan {args.slug}, piece {args.piece}; they are already in orders.md. Read them and start."))
        result = {"launched": slug}
    else:
        if to not in Effort.all():
            raise SystemExit(f"no Effort named {to}")
        orders = Effort(to).dir / "orders.md"
        orders.write_text((orders.read_text() if orders.exists() else "") + f"\n\n{text}\n")
        result = system.tell_coordinator(to, f"New Orders from Plan {args.slug}, piece {args.piece}, are appended to orders.md; re-read it and plan the work.")
    plans.routed(args.slug, args.piece, to)
    kind, slug = plans.target(args.slug, to)
    linked = Effort.maintenance(slug) if kind == "maintenance" else Effort(slug)
    if args.slug not in linked.settings.get("plans", []):
        linked.update_settings(plans=[*linked.settings.get("plans", []), args.slug])
    out({**plan_link(args.slug), "routed": args.piece, "to": to, "result": result})


def plan_done(args):
    plan = plans.read(args.slug)
    plan["status"] = "done"
    plans.write(args.slug, plan)
    plans.log(args.slug, "done")
    if args.slug in Effort.maintenance_all():
        # Its Maintenance Effort is finished too; the Maintainer's Stop hook now requires the final Status Report.
        Effort.maintenance(args.slug).log("plan-done", plan=args.slug)
    out({**plan_link(args.slug), "plan": args.slug, "status": "done"})


PLAN_ACTIONS = {
    "new": plan_new, "resume": plan_resume, "check": plan_check, "list": plan_list, "ask": plan_ask,
    "answer": plan_answer, "lesson": plan_lesson, "guidance": plan_guidance, "tell": plan_tell, "handoff": plan_handoff, "route": plan_route, "done": plan_done,
    "review": plan_review,
}


def cmd_efforts(args):
    rows = []
    for slug in Effort.all():
        effort = Effort(slug)
        live = live_coordinator(effort)
        rows.append({
            "slug": slug, "archetype": effort.settings.get("archetype"),
            "coordinator": live["agent_status"] if live else "stopped",
            **({"stopped_by_request": effort.settings["stopped"]} if effort.settings.get("stopped") else {}),
            **effort.progress(),
            "link": web.effort_link(slug),
            "space": herdr.space_name(live["pane_id"]) if live else None,
        })
    out(rows)


def session_facts(name: str, agent: dict | None) -> dict:
    # Age and compactions as the bus tracks them (context.py); an agent the bus has not measured yet is read from its transcript.
    from coordinator import context
    return context.facts(bus.call("agent.get", id=name)) or (agents.session_stats(agent) if agent else {})


def cmd_status(args):
    effort = Effort.current(args.effort)
    snap = herdr.snapshot()
    live = {a["pane_id"]: a for a in snap["agents"]}
    spaces = herdr.space_names(snap)
    rows = []
    for name, e in effort.roster.items():
        agent = live.get(e.get("pane_id"), {})
        session = (agent.get("agent_session") or {}).get("value") or e.get("session")
        rows.append({"name": name, "status": agent.get("agent_status", "gone"), "space": spaces.get(e.get("pane_id")), **e,
                     **session_facts(name, agent), **launch.state(session)})
    out({"settings": effort.settings, "roster": rows, "confidence": effort.confidence()})


def claimed_panes() -> set[str]:
    efforts = [Effort(slug) for slug in Effort.all()] + [Effort.overwatch()]
    panes = {e.settings.get("coordinator_pane") for e in efforts}
    panes |= {a.get("pane_id") for e in efforts for a in e.roster.values()}
    return panes | {os.environ.get("HERDR_PANE_ID")}


def cmd_discover(args):
    claimed = claimed_panes()
    home = str(Path.home())
    snap = herdr.snapshot()
    spaces = herdr.space_names(snap)
    out([
        f"{a['pane_id']} {a['agent_status']} \"{spaces[a['pane_id']]}\" {a['cwd'].replace(home, '~')} | {a.get('terminal_title_stripped', '')}"
        for a in snap["agents"]
        if a["pane_id"] not in claimed
    ])




def cmd_attach(args):
    effort = Effort.current(args.effort)
    args.role = args.role or effort.worker_role
    if args.name and len(args.targets) > 1:
        raise SystemExit("--name only works with a single target")
    snap = herdr.snapshot()
    live, spaces = snap["agents"], herdr.space_names(snap)
    reports = []
    for target in args.targets:
        agent = next((a for a in live if target in (a["pane_id"], a.get("name"))), None)
        if not agent:
            reports.append({"agent": target, "error": "no live agent"})
            continue
        repo = git_root(agent["cwd"])
        base = args.name or agent_name(effort.slug, Path(repo).name, *([args.role] if args.role != "dev" else []))
        name, n = base, 2
        while name in effort.roster:
            name, n = agent_name(base, str(n)), n + 1
        check_name(name)
        herdr.rename_agent(agent["pane_id"], name)
        pane_id, origin = herdr.isolate(agent["pane_id"], name)
        origin["name"] = agent.get("name")
        effort.enlist(name, pane_id=pane_id, repo=repo, cwd=agent["cwd"], mode="attached", role=args.role, kind=agent["agent"], origin=origin)
        role = launch.role_of({"role": args.role})
        recall.settings_file(effort, name, args.role)
        # An attached Session was started by hand, so hold it to the table now rather than at its first rotate.
        session = (agent.get("agent_session") or {}).get("value")
        # Sean started it, so the bus adopts it: registered under its Roster name, with the Session it already has.
        identity.launch(name, role, effort.token, identity.lead_of(effort), pane=pane_id, cwd=agent["cwd"], kind=agent["agent"])
        identity.claim(name, session)
        checked = launch.check(role, None, session or "none", pane_id, None) if kind_is_claude(agent) else {}
        report = {**agents.checkin(name), **({"launch": {k: checked[k] for k in ("ok", "problems", "typed")}} if checked else {}), "space": spaces.get(agent["pane_id"]), **follow_up(repo)}
        effort.log("checkin", **report)
        reports.append(report)
    out(reports)


def follow_up(repo: str) -> dict:
    return {"follow_up": "CLAUDE.md does not import AGENTS.md, so the agent never loads AGENTS.md; log it with issue log"} if recall.agents_md_unimported(repo) else {}


def start_in_pane(effort: Effort, name: str, pane_id: str, kind: str, role: str | None, resume: str | None = None, lead: str | None = None,
                  cwd: str | None = None, remote_control: bool = True) -> None:
    try:
        base = launch.without_overrides(effort.settings.get("agent_args", ["--permission-mode", "auto"]))
        extra = []
        # role is the Roster role, so a Review Agent's angle reaches its role files; the bus and the flags take its row.
        row = launch.role_of({"role": role})
        me = identity.launch(name, row, effort.token, identity.lead_of(effort, lead), pane=pane_id, cwd=cwd, kind=kind)
        if kind == "claude":
            extra = ["--settings", str(recall.settings_file(effort, name, role, me["env"], remote_control)),
                     *launch.claude_args(row, resume=resume, remote_control=remote_control), *me["args"]]
        herdr.start_agent(name, pane_id, kind, [*base, *extra])
    except herdr.HerdrError as e:
        if "agent_not_ready" not in str(e):
            raise
        agents.approve(pane_id)
        herdr.call("agent", "wait", pane_id, "--timeout", "60000")
        herdr.rename_agent(pane_id, name)


def record_session(effort: Effort, name: str) -> str | None:
    member = effort.roster[name]
    session = ((herdr.agent_by_pane(member["pane_id"]) or {}).get("agent_session") or {}).get("value")
    if session:
        effort.update_member(name, session=session)
        identity.claim(name, session)
    return session


def reaped(effort: Effort, name: str) -> dict | None:
    member = effort.roster.get(name)
    if not member or member.get("kind", "claude") != "claude" or not member.get("session"):
        return None
    if herdr.agent_by_pane(member["pane_id"]):
        return None
    try:
        herdr.call("pane", "get", member["pane_id"])
    except herdr.HerdrError:
        return None
    setup.end(name, "reaped", "its pane is back at a shell")
    return member


def revive(effort: Effort, name: str) -> str | None:
    member = reaped(effort, name)
    if not member:
        return None
    if launch.role_of(member) in launch.FRESH_ONLY:
        # The Architect is never brought back for a message: what is sent to it waits in the Architect Queue for a fresh one.
        return None
    start_in_pane(effort, name, member["pane_id"], "claude", member.get("role"), resume=member["session"], lead=member.get("lead"), cwd=member.get("cwd"))
    session = record_session(effort, name)
    effort.log("revived", agent=name, session=session)
    return session


def not_reaped(effort: Effort, name: str, action: str) -> None:
    if reaped(effort, name):
        raise SystemExit(f"{name} was reaped for idling, so there is nothing to {action}; `mcp__bus__tell` to {name} resumes it")


def cmd_hold(args):
    effort = Effort.current(args.effort)
    if args.clear:
        effort.update_settings(hold=None)
        effort.log("hold-cleared")
        return out({"effort": effort.slug, "hold": None, "note": "resume work now"})
    if not args.reason:
        raise SystemExit("name the reason to wait, or pass --clear")
    effort.update_settings(hold={"reason": args.reason, "at": now()})
    effort.log("hold", reason=args.reason)
    out({"effort": effort.slug, "hold": args.reason, "note": "clear it with `hold --clear` as soon as the reason has passed"})


def cmd_pause(args):
    # Sean's pause is bus state: the whole system, or one Effort; nothing paused is woken or routed to (holds.py).
    if args.slug:
        result = Effort.current(args.slug).pause()
        return out({**result, "note": f"its agents get no Wake-Ups or messages until `coord resume {args.slug}`"})
    result = bus.call("pause", effort=None, on=True)
    out({**result, "note": "Watcher reminders, Wake-Ups, and routing are off for all but the Overwatcher until `coord resume`"})


def cmd_resume(args):
    if args.slug:
        result = Effort.current(args.slug).pause(on=False)
        return out({**result, "note": "its waiting messages are delivered now"})
    result = bus.call("pause", effort=None, on=False)
    out({**result, "note": "Watcher reminders are back on; start any stopped Watchers"})


def kind_is_claude(agent: dict) -> bool:
    return agent.get("agent") == "claude"


def cmd_rotate(args):
    effort = Effort.current(args.effort)
    member = effort.roster.get(args.agent)
    if not member:
        raise SystemExit(f"{args.agent} is not on the Roster")
    if launch.role_of(member) in launch.FRESH_ONLY:
        raise SystemExit(f"{args.agent} is never rotated: it ends, and the next one starts fresh from the Design Document")
    pane, cwd = member["pane_id"], member["cwd"]
    old = herdr.call("agent", "get", pane)["agent"]
    if old["agent_status"] not in ("idle", "done"):
        raise SystemExit(f"{args.agent} is {old['agent_status']}; rotate only an idle agent at a Task boundary")
    dirty = agents.unsaved(cwd)
    if dirty and not args.force:
        raise SystemExit(f"{args.agent} has unsaved work ({', '.join(dirty)}); have it commit, or pass --force once its Handoff Note lists every file")
    if why := herdr.start_refusal():
        raise SystemExit(f"not rotating {args.agent}: its new Session could not start ({why}); the old one keeps running")
    note = agents.handoff(pane)
    if missing := [f for f in dirty if f not in note]:
        raise SystemExit(f"the Handoff Note does not mention unsaved {', '.join(missing)}; not rotating")
    stamp = now().replace(":", "").replace("+0000", "Z")
    path = effort.dir / "handoffs" / f"{args.agent}-{stamp}.md"
    path.parent.mkdir(exist_ok=True)
    path.write_text(note + "\n")
    orders = effort.dir / "orders.md"
    orders = f"# Orders\n{orders.read_text()}\n\n" if orders.exists() else ""
    brief = (
        f"You are {args.agent}, continuing an Effort in {cwd} after a Session Rotation; your old Session's context was cleared on purpose.\n\n"
        f"{orders}"
        "Settled answers live in your repo's AGENTS.md, CLAUDE.md, and docs" + (", and in the Orders above" if orders else "") + "; read them before asking anything.\n\n"
        f"# Handoff Note from your previous Session\n{note}\n\n"
        "Check git status and your branch, then reply with three bullets on where you are and your next step, and continue."
    )
    brief_path = path.with_suffix(".brief.md")
    brief_path.write_text(brief)
    try:
        ending.end(pane)
    except agents.AgentError as e:
        effort.log("rotate-refused", agent=args.agent, handoff=str(path), error=str(e))
        raise SystemExit(f"not rotating {args.agent}: its old Session would not end ({e}); it keeps running, and its Handoff Note is {path}")
    start_in_pane(effort, args.agent, pane, member.get("kind", "claude"), member.get("role"), lead=member.get("lead"), cwd=cwd)
    focus = member.get("focus")
    herdr.label_tab(pane, f"{args.agent} · {focus}" if focus else args.agent)
    try:
        messages.brief(args.agent, brief)
    except Exception as e:
        effort.log("rotate-unbriefed", agent=args.agent, brief=str(brief_path), error=str(e))
        raise SystemExit(f"{args.agent} restarted but was not briefed ({e}); send it {brief_path} before anything else")
    new = herdr.call("agent", "get", pane)["agent"]
    session = lambda a: a.get("agent_session", {}).get("value")
    effort.update_member(args.agent, rotated=now(), handoff=str(path))
    record_session(effort, args.agent)
    effort.log("rotated", agent=args.agent, old_session=session(old), new_session=session(new), handoff=str(path))
    out({"rotated": args.agent, "old_session": session(old), "new_session": session(new), "handoff": str(path)})


def live_harness() -> list[str]:
    # The bus's harness slot: every Harness Agent still in its lifecycle.
    return setup.holding("harness")


def start_harness(slug: str, task: str) -> None:
    # One Harness Agent at a time, in its own worktree of this repo; the Overwatcher lands its work like a Maintenance Agent's.
    if busy := live_harness():
        raise SystemExit(f"a Harness Agent is already running ({', '.join(busy)}); land or close it first")
    name = f"harness-{slug}"
    effort = Effort.harness()
    out(spawn(effort, name, "harness", str(ROOT), task=harness.kickoff(task), worktree=f"harness/{slug}"))
    effort.update_member(name, focus=task[:120])
    effort.log("harness-task", agent=name, task=task)


def cmd_harness_start(args):
    start_harness(harness.slug_for(args.slug), " ".join(args.task))


def cmd_harness_audit(args):
    start_harness(harness.audit_slug(), harness.audit_task())


def main_checkout_only(what: str) -> None:
    if system.git(ROOT, "rev-parse", "--git-dir") != system.git(ROOT, "rev-parse", "--git-common-dir"):
        raise SystemExit(f"this is a linked worktree; {what} from the main checkout")


def cmd_harness_check(args):
    # Run only when asked (Sean): reset drift from the manifest, and post every unknown skill or plugin as a Decision.
    main_checkout_only("run the audit and reset")
    out(drift.check())


def cmd_harness_settle(args):
    # Sean's answers to those Decisions: Remove happens now; Adopt and Allow change the repo, so they become one Harness Agent Task.
    main_checkout_only("act on the audit's Decisions")
    result = drift.settle()
    page = Effort.harness()
    if result["task"]:
        if busy := live_harness():
            result["waiting"] = f"{', '.join(busy)} is running; settle again once it lands"
        else:
            slug = harness.slug_for("drift " + datetime.now().strftime("%m%d %H%M"))
            start_harness(slug, "Act on Sean's answers from the audit and reset:\n" + result["task"])
            for pid in result["handoff"]:
                page.pop_pending(pid, f"handed to harness-{slug}")
            page.log("drift-handoff", agent=f"harness-{slug}", ids=result["handoff"])
            result["started"] = f"harness-{slug}"
    out({k: v for k, v in result.items() if k != "task"})


def cmd_harness_close(args):
    # For work that is not landed, such as an audit: keep any audit findings on the Harness page, then retire the agent.
    effort = Effort.harness()
    if args.agent not in effort.roster:
        raise SystemExit(f"{args.agent} is not on the Harness page's Roster")
    kept = harness.save_audit(effort.roster[args.agent]["cwd"])
    out({"agent": args.agent, **({"audit": str(kept)} if kept else {}), "retired": retire(effort, args.agent)})


def cmd_architect_start(args):
    # Architect work for the Overwatcher is a Task on the Architect Queue, run by a fresh Architect without Remote Control;
    # only Sean's Start meeting button (or architect_call_meeting) opens an Architect to him (DESIGN.md gap 14).
    task = " ".join(args.task or []).strip()
    if not task:
        raise SystemExit("architect start needs a Task, which it queues as Architect Queue work; to open a meeting when Sean asks "
                         "for one, use architect_meet (`coord architect meet`), the same as his Start meeting button")
    # A Task is real work, so it goes as a question (architect_ask), which starts a run; a plain send would only be filed.
    sent = bus.call("architect.ask", text=task)
    out({"architect": "queued", "item": sent.get("review"), "sent": sent["id"]})


def cmd_architect_meet(args):
    # The same code as Sean's Start meeting button; the start runs before this process exits.
    out(architect.meet(interrupt=args.interrupt, wait=True))


def cmd_architect_stop(args):
    # Its Session exits cleanly; the next `architect start` is a fresh Session briefed from the Design Document.
    effort = Effort.architect()
    member = effort.roster.get(ARCHITECT_AGENT)
    if not member or not herdr.agent_by_pane(member["pane_id"]):
        return out({"architect": "not running"})
    ending.end(member["pane_id"], ARCHITECT_AGENT, "stopped", "stopped on request")
    effort.log("stopped", agent=ARCHITECT_AGENT)
    out({"architect": "stopped", "pane": member["pane_id"], "next": "queued Architect work starts a fresh one; Sean opens a meeting from the Architect page"})


def cmd_architect_save(args):
    main_checkout_only("save the Design Document")
    try:
        result = architect.save(" ".join(args.message))
    except architect.SaveError as e:
        raise SystemExit(str(e))
    out(result)


def live_workers() -> list[str]:
    # The bus's maintenance slot: at most two Maintenance Agents in their lifecycle at once, by Sean's order (lifecycle.CAPACITY).
    return setup.holding("maintenance")


def cmd_spawn(args):
    effort = Effort.current(args.effort)
    task, task_file = getattr(args, "task", None), getattr(args, "task_file", None)
    if task and task_file:
        raise SystemExit("pass --task or --task-file, not both")
    task = Path(task_file).read_text() if task_file else task or ""
    out(spawn(effort, args.name, args.role or effort.worker_role, args.repo, args.kind, task=task, worktree=args.worktree, base=args.base,
              for_agent=args.for_agent))


def spawn(effort: Effort, name: str | None, role: str, repo: str, kind: str = "claude", task: str = "",
          worktree: str | None = None, base: str | None = None, for_agent: str | None = None, remote_control: bool = True) -> dict:
    """Start one agent on an Effort's Roster in a place the bus sets up, its opening message the Task alone (its role file comes
    from its start hooks, roles.py); remote_control False keeps Remote Control off whatever the Agent Table says (launch.expected).

    Refused without a Task: one sent after the start is a race the agent can lose, asking for its work before it arrives.
    """
    if not task.strip():
        raise SystemExit("an agent starts with its Task: pass --task TEXT or --task-file PATH (the spawn tool's task), "
                         "so it reaches the agent as its opening message")
    roster = effort.roster
    if role == "maintenance" and not effort.is_maintenance:
        raise SystemExit("a Maintenance Agent belongs to a Maintenance Effort: pass --maintenance <slug>")
    beside = roster[for_agent] if role != "dev" and for_agent else None
    repo = beside["repo"] if beside else setup.git_root(repo)
    name = name or agent_name(effort.slug, Path(repo).name, *([role] if role != "dev" else []))
    if name in roster:
        raise SystemExit(f"{name} is already on the Roster; pass --name")
    # The bus takes the agent's slot (two Maintenance Agents, one Harness Agent, Maintainer, or Architect) and makes its space and worktree.
    placed = setup.space(effort, name, role, identity.lead_of(effort, for_agent), repo, worktree, base, beside)
    repo, cwd, mode, pane_id, workspace = placed["repo"], placed["cwd"], placed["mode"], placed["pane_id"], placed["workspace"]
    try:
        setup.ready(pane_id)
        start_in_pane(effort, name, pane_id, kind, role, lead=for_agent, cwd=cwd, remote_control=remote_control)
    except (Exception, SystemExit) as e:
        # A bus refusal is a SystemExit, and it fails the start as surely as a Herdr error.
        raise SystemExit(f"error: {setup.undo(name, placed, e)}") from e
    effort.enlist(name, pane_id=pane_id, repo=repo, cwd=cwd, mode=mode, role=role, kind=kind, lead=for_agent,
                  **({"workspace": workspace} if workspace else {}))
    session = record_session(effort, name)
    herdr.label_tab(pane_id, name)
    messages.brief(name, task)
    return {"spawned": name, "pane": pane_id, "cwd": cwd, "session": session, "briefed": True, **follow_up(repo)}


def cmd_label(args):
    effort = Effort.current(args.effort)
    text = " ".join(args.text)
    if args.agent == "self":
        pane, prefix = os.environ["HERDR_PANE_ID"], f"coord:{effort.slug}" if os.environ.get("COORD_EFFORT") else "overwatch"
    else:
        pane, prefix = effort.roster[args.agent]["pane_id"], args.agent
        effort.update_member(args.agent, focus=text)
    label = f"{prefix} · {text}" if text else prefix
    out({"label": label, "renamed": herdr.label_tab(pane, label)})


MAINTAINER_TASK = ("Read your Inbox with mcp__bus__inbox and your Work Queue with mcp__bus__work_list, then carry on with it in its order: "
                   "bus first, the Web Page second.")


def cmd_maintainer(args):
    effort = Effort.current(args.effort)
    if "maintainer" in effort.roster and herdr.agent_by_pane(effort.roster["maintainer"]["pane_id"]):
        return out({"maintainer": "running"})
    if "maintainer" in effort.roster:
        effort.discharge("maintainer")
    branch = "overwatch-maint"
    if not system.git(ROOT, "branch", "--list", branch):
        system.git(ROOT, "branch", branch, "HEAD")
    cmd_spawn(argparse.Namespace(
        effort=args.effort, repo=str(ROOT), worktree=branch, base=None, role="maintainer",
        for_agent=None, name="maintainer", kind="claude", task=MAINTAINER_TASK,
    ))


def cmd_tell(args):
    effort = Effort.current(args.effort)
    text = " ".join(args.text)
    resumed = revive(effort, args.agent)
    result = {**messages.send(args.agent, text, expect=args.expect * 60 if args.expect else None), **({"resumed": resumed} if resumed else {})}
    effort.log("told", agent=args.agent, **result)
    out(result)


def cmd_tell_overwatch(args):
    effort = Effort.current(args.effort)
    text = " ".join(args.text)
    result = messages.send("overwatch", f"COORD>OW: coord-{effort.slug}: {text}")
    effort.log("told-overwatch", text=text)
    out(result)


def cmd_brief(args):
    effort = Effort.current(args.effort)
    if member := reaped(effort, args.agent):
        said = agents.transcript_said(member["cwd"], member["session"]) or ""
        return out({"agent": args.agent, "status": "reaped", "session": member["session"], "said": llm.condense(said, args.limit) if said else "",
                    "resume": f"coord tell {args.agent} ... resumes it"})
    out(agents.brief(args.agent, args.limit))


def cmd_checkin(args):
    revive(Effort.current(args.effort), args.agent)
    agent = herdr.call("agent", "get", args.agent)["agent"]
    stats = {**session_facts(args.agent, agent), **launch.state((agent.get("agent_session") or {}).get("value"))}
    result = {**agents.checkin(args.agent), "space": herdr.space_name(args.agent), **stats}
    Effort.current(args.effort).log("checkin", **result)
    out(result)


def worker(effort: Effort, name: str) -> dict:
    # A worker released from the Roster before its landing finished is still known to the bus, so it can still be landed and retired.
    if name in effort.roster:
        return effort.roster[name]
    rec = bus.call("agent.get", id=name)
    if not rec or rec.get("effort") != effort.token or not rec.get("cwd"):
        raise SystemExit(f"{name} is not on {effort.token or 'the Overwatcher'}'s Roster or known to the bus there")
    return {"pane_id": rec.get("pane"), "cwd": rec["cwd"], "workspace": rec.get("workspace"), "role": rec.get("role"),
            "mode": f"worktree:{rec['branch']}" if rec.get("branch") else None}


def cmd_land(args):
    effort = Effort.current(args.effort)
    member = worker(effort, args.agent)
    since, given = getattr(args, "since", None), getattr(args, "head", None)
    # The head and its commits come from the lead's approval on the bus, never from chat (readiness.py).
    if not (approval := readiness.approval(args.agent)):
        raise system.LandError(f"{args.agent} has no approval on the bus; its lead approves it with ready_approve at the head its "
                               "ready-to-land names, then land it", "system")
    head = approval["head"]
    if given and given != head and not (len(given) >= 7 and head.startswith(given)):
        raise system.LandError(f"head {given} is not the approved head {head[:12]}; land without a head, or with the approved one", "system")
    try:
        result = system.land(member["cwd"], since, head, member.get("role"), approval["commits"])
    except system.LandError as e:
        # Only a refusal of the worker's own branch or worktree means it must change them, so only that lifts the freeze at the head
        # it reported (readiness.py); main held, the live system, or a lost reply leaves a fit worktree frozen for the retry.
        if e.kind == "worker":
            readiness.clear(args.agent, f"the land was refused: {e}")
        raise
    for slug, piece, sha in system.landed_pieces(ROOT, result["from"]) if result.get("from") else []:
        # Only a Plan routed to the Maintainer has a Maintenance Effort; a land never makes one (pages.py).
        if slug in Effort.maintenance_all():
            work = Effort.maintenance(slug)
            work.log("landed", piece=piece, commit=sha)
            # Landing its work means it is no longer waiting, so a Hold left behind is cleared rather than left to drift.
            if work.settings.get("hold"):
                work.update_settings(hold=None)
                work.log("hold-cleared", reason=f"piece {piece} landed")
    if result.get("landed"):
        result["work"] = bus.call("work.landed", worker=args.agent, commits=result.get("commits"))["landed"]
    # The landed worker is retired first, so the files change is never routed to an agent about to close.
    if member.get("role") in ("maintenance", "harness"):
        runs.step(f"retiring {args.agent}")
        result["retired"] = retire(effort, args.agent, {**member, "mode": f"worktree:{result['landed']}"} if result.get("landed") else member)
    # The bus tells exactly the agents each changed file concerns (routing.FILE_RULES), each with only its own files.
    if result["changed"]:
        runs.step("telling the agents the landed files concern")
        result["told"] = bus.call("publish", type="files", files=result["changed"], commits=result["commits"],
                                  # Only when some were deleted: a server still on the old publish takes no deleted.
                                  **({"deleted": result["deleted"]} if result.get("deleted") else {}))["to"]
    effort.log("landed", agent=args.agent, **result)
    out(result)


def cmd_contract(args):
    # The same check the Guard makes for the Overwatcher, by hand.
    gaps = contract.missing(ROOT)
    out({"met": not gaps, "missing": [{"name": t["name"], "check": t["check"]} for t in gaps]})
    if gaps:
        raise SystemExit(1)


def cmd_install(args):
    # In-place items run from wherever the install points them, so only the main checkout may install for real.
    if not args.check and system.git(ROOT, "rev-parse", "--git-dir") != system.git(ROOT, "rev-parse", "--git-common-dir"):
        raise SystemExit("this is a linked worktree; install from the main checkout, or use --check")
    out(install.run(check=args.check))


def retire(effort: Effort, name: str, member: dict | None = None) -> dict:
    # A Maintenance or Harness Agent's work is on main now, so it closes: Claude exits, then its worktree and workspace go.
    member = member or effort.roster[name]
    done = {}
    try:
        ending.end(member.get("pane_id"), name, "retired", "its work landed")
        done["exited"] = True
        if member.get("workspace"):
            herdr.call("worktree", "remove", "--workspace", member["workspace"], "--force")
            done["worktree"] = "removed"
        else:
            if member.get("cwd") and subprocess.run(["git", "-C", str(ROOT), "worktree", "remove", member["cwd"]], capture_output=True).returncode == 0:
                # No Herdr workspace on record, so git removes the worktree, and refuses if it holds uncommitted work.
                done["worktree"] = "removed"
            if member.get("pane_id") and herdr.bare_shell(member["pane_id"]):
                herdr.call("pane", "close", member["pane_id"])
                done["pane"] = "closed"
    except (agents.AgentError, herdr.HerdrError) as e:
        done["error"] = str(e)
        setup.end(name, "retired", "retired")
    # The bus keeps the branch from setup; a worker re-attached since has mode "attached", which names none.
    mode = member.get("mode") or ""
    branch = (bus.call("agent.get", id=name) or {}).get("branch") or (mode.removeprefix("worktree:") if mode.startswith("worktree:") else "")
    if branch and subprocess.run(["git", "-C", str(ROOT), "branch", "-d", branch], capture_output=True).returncode == 0:
        done["branch"] = "deleted"
    effort.discharge(name)
    effort.log("retired", agent=name, **done)
    return done


def cmd_tell_coordinator(args):
    effort = Effort.current(args.effort)
    if args.slug not in Effort.all():
        raise SystemExit(f"no Effort named {args.slug}")
    text = " ".join(args.text)
    result = system.tell_coordinator(args.slug, text)
    effort.log("told-coordinator", slug=args.slug, text=text, result=result)
    out({"coordinator": args.slug, "result": result})


def cmd_broadcast(args):
    effort = Effort.current(args.effort)
    text = " ".join(args.text)
    result = system.broadcast(text)
    effort.log("broadcast", text=text, result=result)
    out(result)


def cmd_approve(args):
    effort = Effort.current(args.effort)
    not_reaped(effort, args.agent, "approve")
    result = agents.approve(args.agent)
    effort.log("approved", agent=args.agent, **result)
    out(result)


def cmd_choose(args):
    effort = Effort.current(args.effort)
    not_reaped(effort, args.agent, "choose")
    result = agents.choose(args.agent, args.option)
    effort.log("chose", agent=args.agent, **result)
    out(result)


def cmd_read(args):
    # Herdr refuses a scrollback read while an agent is blocked; only its visible screen can be read then.
    visible = args.visible or agents.status(args.agent) == "blocked"
    out(screen.strip_panel(herdr.visible(args.agent) if visible else herdr.read(args.agent, args.lines)))


def cmd_screen(args):
    out({"agent": args.agent, "status": agents.status(args.agent), "screen": screen.strip_panel(herdr.visible(args.agent))})


def cmd_keys(args):
    effort = Effort.current(args.effort)
    herdr.send_keys(args.agent, args.keys)
    effort.log("keys", agent=args.agent, keys=args.keys)


def cmd_rehome(args):
    effort = Effort.current(args.effort)
    member = effort.roster.get(args.agent)
    if not member:
        raise SystemExit(f"{args.agent} is not on the Roster")
    snap = herdr.snapshot()
    home = herdr.checkout_workspace(snap, member["cwd"])
    if not home:
        raise SystemExit(f"no Herdr workspace holds {member['cwd']}; nothing to move into")
    current = next((a["workspace_id"] for a in snap["agents"] if a["pane_id"] == member["pane_id"]), None)
    if current == home:
        return out({"rehomed": args.agent, "pane": member["pane_id"], "moved": False})
    result = herdr.call("pane", "move", member["pane_id"], "--new-tab", "--workspace", home, "--no-focus")["move_result"]
    pane = result["pane"]["pane_id"]
    effort.update_member(args.agent, pane_id=pane)
    focus = member.get("focus")
    herdr.label_tab(pane, f"{args.agent} · {focus}" if focus else args.agent)
    effort.log("rehomed", agent=args.agent, old_pane=member["pane_id"], pane_id=pane)
    out({"rehomed": args.agent, "pane": pane, "space": herdr.space_name(pane), "closed_workspace": result.get("closed_workspace_id")})


def cmd_close_pane(args):
    effort = Effort.current(args.effort)
    name = next((n for n, e in effort.roster.items() if args.target in (n, e.get("pane_id"))), None)
    pane = effort.roster[name]["pane_id"] if name else args.target
    released = {j.get("pane_id") for j in effort.journal(100000) if j.get("event") == "discharged"}
    if not name and pane not in released:
        raise SystemExit(f"{args.target} is not on this Effort's Roster and was never released from it")
    if not herdr.bare_shell(pane):
        raise SystemExit(f"{pane} is still running something other than a bare shell (Claude, or a command); not closing it")
    herdr.call("pane", "close", pane)
    if name:
        effort.discharge(name)
        setup.end(name, "exited", "its pane was closed")
    effort.log("pane_closed", pane_id=pane, agent=name)
    out({"closed": pane, "discharged": name})


def cmd_release(args):
    effort = Effort.current(args.effort)
    entry = effort.roster.get(args.agent, {})
    origin = entry.get("origin")
    if origin and herdr.agent_by_pane(entry["pane_id"]):
        pane_id = herdr.restore(entry["pane_id"], origin)
        if origin.get("name"):
            herdr.rename_agent(pane_id, origin["name"])
        else:
            herdr.call("agent", "rename", pane_id, "--clear")
        effort.discharge(args.agent)
        setup.end(args.agent, "released", "released back to Sean")
        return out(f"released {args.agent}; its pane is back in its original tab")
    effort.discharge(args.agent)
    setup.end(args.agent, "released", "released from the Roster")
    out(f"released {args.agent} from the Roster; its pane is untouched")


def cmd_watch(args):
    watch.run(Effort.current(args.effort), args.interval)


def cmd_overwatch(args):
    watch.run_overwatch(args.interval)


def cmd_reply(args):
    effort = Effort.current(args.effort)
    verdict = gate.decide(effort, args.agent, args.request, args.draft, args.category)
    if verdict["auto"]:
        out({"sent": messages.answer(args.agent, effort.roster.get(args.agent, {}).get("pane_id"), args.draft), "gate": verdict})
        return
    member = effort.roster.get(args.agent, {})
    pid = effort.add_pending(agent=args.agent, repo=Path(member.get("repo", "")).name, about=member.get("focus", ""), request=args.request, draft=args.draft, category=verdict["category"], reason=verdict["reason"],
                             background=f"{args.agent} asked: {args.request}\nDraft reply: {args.draft}\nWhy it came to you: {verdict['reason']}")
    out({"escalate": pid, "gate": verdict})


def cmd_pending(args):
    out(Effort.current(args.effort).pending)


def cmd_resolve(args):
    effort = Effort.current(args.effort)
    item = effort.pending.get(args.id)
    if not item:
        raise SystemExit(f"no pending question {args.id}")
    answer = args.answer or item.get("draft")
    if not answer:
        raise SystemExit(f"{args.id} has no draft; pass --answer")
    # Only a Roster agent can be waiting on the answer; a Coordinator-owned Decision, or a stand-in like "self", is just recorded.
    sent = messages.answer(item["agent"], effort.roster[item["agent"]].get("pane_id"), answer) if item.get("agent") in effort.roster else None
    effort.pop_pending(args.id, outcome=answer)
    if "category" not in item:
        return out({"resolved": args.id, "sent": sent})
    agreed = args.answer is None or args.agreed
    effort.add_precedent(item["category"], item["request"], item["draft"], answer, agreed)
    out({"sent": sent, "agreed": agreed, "confidence": effort.confidence()[item["category"]]})


def cmd_force_close(args):
    if os.environ.get("COORD_EFFORT"):
        raise SystemExit("force-close is the Overwatcher's; a Coordinator closes its Decisions with resolve")
    effort = Effort.current(args.slug)
    if args.id not in effort.pending:
        raise SystemExit(f"no pending question {args.id} in {args.slug}")
    reason = " ".join(args.reason.split())
    item = effort.pop_pending(args.id, outcome=f"Closed by the Overwatcher: {reason}")
    effort.log("force-closed", id=args.id, reason=reason, agent=item.get("agent"), about=item.get("about"))
    out({"closed": args.id, "effort": args.slug, "reason": reason})


OUTWARD = re.compile(r"\b(PRs?|pull requests?|merge[sd]?|merging|push(es|ed|ing)?)\b", re.IGNORECASE)


def cmd_decide(args):
    effort = Effort.current(args.effort)
    repo = args.repo or (args.agent and Path(effort.roster.get(args.agent, {}).get("repo", "")).name)
    if args.agent and not repo:
        raise SystemExit(f"{args.agent} is not on the Roster; pass --repo")
    if not args.change and OUTWARD.search(" ".join([args.context, *(args.choice or [])])):
        raise SystemExit("this is about a PR, merge, or push; pass --change with what the change contains and where it goes")
    item = {"agent": args.agent, "repo": repo, "about": args.about, "change": args.change, "context": args.context}
    pid = effort.add_pending(args.background, **{k: v for k, v in item.items() if v}, choices=args.choice or [], thread=[])
    out({"posted": pid, "headline": headline(effort.pending[pid])})


def cmd_note(args):
    effort = Effort.current(args.effort)
    effort.add_to_thread(args.id, "coordinator", " ".join(args.text))
    out({"noted": args.id})


def cmd_report_set(args):
    effort = Effort.current(args.effort)
    results = [{"label": label, "url": url} for label, url in args.link or []] + [{"label": label, "value": value} for label, value in args.fact or []]
    out({**effort.report(args.state, args.summary, results, args.drop or [], getattr(args, "short", None)), "link": web.effort_link(effort.slug, effort.settings.get("kind"))})


def cmd_jobs(args):
    from coordinator import jobs
    out({"pruned": jobs.prune()} if args.prune else jobs.runs())


def cmd_throttle(args):
    if args.action == "record":
        return throttle.record()
    if args.action == "timeline":
        day = args.day or datetime.now().date().isoformat()
        lines = throttle.timeline(day, args.since, args.every)
        return out("\n".join(lines) if lines else f"no History for {day}")
    if args.action == "sample":
        return out(throttle.sample())
    if args.action == "priorities":
        entry = throttle.latest() or throttle.sample()
        return out({**limits.current(), "most_important_first": limits.ranked(entry["agents"])})
    if args.action == "limits":
        # A dry evaluation of the current sample: never acts, never opens an episode, so it is safe with any override.
        overrides = {k: json.loads(v) if v[:1] in "0123456789-tf{" else v for k, _, v in (o.partition("=") for o in args.set or [])}
        rules = limits.load(overrides)
        entry = throttle.sample()
        name, why = limits.level(entry["machine"], rules)
        return out({"level": name, "why": why, "dry_run": rules["hard"]["dry_run"], "hard_limit_order": [limits.describe(a) for a in limits.order(entry)]})
    result = {"start": throttle.start, "stop": throttle.stop, "status": throttle.status}[args.action]()
    if args.action == "status":
        rules = limits.load()
        result = {**result, "limit": limits.current(), "dry_run": rules["hard"]["dry_run"], "thresholds": limits.thresholds(rules, (throttle.latest() or {}).get("machine"))}
    out(result)


def cmd_doing(args):
    # An agent's own short status, the second half of its chip on the Web Page; found by the pane it runs in.
    pane = os.environ.get("HERDR_PANE_ID")
    for effort in Effort.every():
        for name, member in effort.roster.items():
            if pane and member.get("pane_id") == pane:
                effort.update_member(name, reported=args.text, reported_at=now())
                return out({"agent": name, "effort": effort.slug, "doing": args.text})
    raise SystemExit("this pane is on no Roster, so there is no card to update")


def cmd_talks_to(args):
    out(bus.call("talks_to", id=args.agent))


def cmd_send(args):
    out(bus.call("send", to=args.to, text=" ".join(args.text), **({"expect": args.expect * 60} if args.expect else {}),
                 **({"urgent": True} if args.urgent else {})))


def cmd_failures(args):
    out(bus.call("failures", open_only=not args.all))


def cmd_runs(args):
    # live only when asked, so plain `coord runs` also reads a server from before the flag.
    out(bus.call("run.list", **({"live": True} if args.live else {})))


def cmd_failure_close(args):
    # With --agent or --kind every word is the note; else the first word names the Failures (f12, f12,f14, or f12-f66).
    if args.agent or args.kind:
        out(bus.call("failure.close", note=" ".join([args.id, *args.note]), **{k: v for k, v in (("agent", args.agent), ("kind", args.kind)) if v}))
    elif "," in args.id or "-" in args.id:
        out(bus.call("failure.close", ids=[args.id], note=" ".join(args.note)))
    else:
        out(bus.call("failure.close", id=args.id, note=" ".join(args.note)))


def cmd_inbox(args):
    out(bus.call("inbox", all=args.all))


def cmd_ack(args):
    out(bus.call("ack", wake=args.wake))


def cmd_wake(args):
    # One pass of the waker the web server runs every few seconds; for when the server is down.
    from coordinator import wake
    out(wake.step())


def cmd_shutdown(args):
    # The whole system down: every agent marked to come back, its Session ended cleanly, the web server last.
    from coordinator import restart
    out(restart.shutdown())


def cmd_restart_overwatcher(args):
    from coordinator import restart
    out(restart.overwatcher_later())


def cmd_start(args):
    # The whole system up: the web server (the bus), then every agent marked at shutdown or left running by a reboot.
    from coordinator import restart
    out(restart.start(args.port))


def cmd_model(args):
    if args.model:
        return out(launch.set_model(args.role, args.model))
    roles = [args.role] if args.role else list(launch.table())
    out({role: launch.model_for(role) for role in roles})


def cmd_repair(args):
    # The same repair tools the bus serves over MCP, for whoever runs this (its token says who; none is Sean).
    from coordinator import repair
    fields = {k: v for k, v in vars(args).items() if k in ("agent", "action", "lead", "effort_token", "restore", "why", "file", "head") and v is not None}
    if "effort_token" in fields:
        fields["effort"] = fields.pop("effort_token")
    out(repair.run(args.tool, repair.caller(), **fields))


def cmd_instruct(args):
    out(bus.call("instruct", to=args.agent, text=" ".join(args.text)))


def cmd_paused(args):
    out(bus.call("pause.show"))


def cmd_where(args):
    # Who runs where, by the bus: every agent it launched, with its role, Effort, lead, pane, checkout, and Session.
    out(bus.call("where"))


def cmd_whoami(args):
    out(bus.call("whoami"))


def cmd_bus_import_check(args):
    # Reads only: what the bus's one-time import would do to the main checkout's tmp/ as it is now.
    from coordinator import legacy
    out(legacy.dry_run(Path(args.tmp) if args.tmp else bus.MAIN / "tmp"))


def cmd_link(args):
    effort = Effort.current(args.effort)
    out({"link": web.plan_link(args.plan) if args.plan else web.effort_link(effort.slug, effort.settings.get("kind"))})


def cmd_report_show(args):
    reports = Effort.current(args.effort).reports(args.history)
    out(reports if args.history > 1 else (reports[0] if reports else {}))


def cmd_issue_log(args):
    effort = Effort.current(args.effort)
    member = effort.roster.get(args.agent, {}) if args.agent else {}
    repo = args.repo or member.get("repo")
    if not repo:
        raise SystemExit("pass --repo, or --agent for an agent on the Roster")
    branch = args.branch or (member.get("cwd") and subprocess.run(["git", "-C", member["cwd"], "branch", "--show-current"], capture_output=True, text=True).stdout.strip())
    issue = issues.log(repo, args.title, args.details, effort=effort.slug, agent=args.agent, branch=branch, pr=args.pr)
    effort.log("issue", id=issue["id"], title=args.title)
    out(issue)


def cmd_issue_list(args):
    out([i for i in issues.issues(args.repo) if not args.open or i["status"] == "open"])


def cmd_issue_close(args):
    out(issues.close(args.id, args.note))


def cmd_work_add(args):
    if bool(args.text) == bool(args.text_file):
        raise SystemExit("pass the piece's text word for word as --text TEXT or --text-file PATH")
    text = Path(args.text_file).read_text() if args.text_file else args.text
    out(bus.call("work.add", effort=args.target, piece=args.piece, text=text, priority=args.priority,
                 **({"lead": args.lead} if args.lead else {}), **({"note": args.note} if args.note else {})))


def cmd_work_list(args):
    out(bus.call("work.list", **({"lead": args.lead} if args.lead else {}), **({"effort": args.of} if args.of else {}), all=args.all))


def cmd_work_move(args):
    if args.to is None and not args.priority:
        raise SystemExit("pass --to POSITION, --priority, or both")
    out(bus.call("work.move", id=args.id, **({"to": args.to} if args.to is not None else {}), **({"priority": args.priority} if args.priority else {})))


def cmd_work_hold(args):
    out(bus.call("work.hold", id=args.id, reason=" ".join(args.reason) or None, clear=args.clear))


def cmd_work_close(args):
    out(bus.call("work.close", id=args.id, note=" ".join(args.note)))


def cmd_work_note(args):
    out(bus.call("work.note", id=args.id, text=" ".join(args.text), **({"replaces": args.replaces} if args.replaces else {})))


def cmd_work_start(args):
    """Start a queued item's worker with the item's text, word for word, and its notes as its Task, in the one spawn call."""
    item = bus.call("work.startable", id=args.id)
    effort = Effort.current(item["effort"])
    piece = workqueue.name(item["piece"])
    if effort.is_maintenance:
        # The Maintainer's convention (roles/maintainer.md): this repo, worktree maint/<slug>-<piece>, named <slug>-<piece>.
        defaults = {"repo": str(ROOT), "worktree": f"maint/{effort.slug}-{piece}", "name": workqueue.worker_name(effort.token, item["piece"]), "role": "maintenance"}
    else:
        defaults = {"repo": None, "worktree": None, "name": None, "role": effort.worker_role}
    chosen = {k: getattr(args, k) or v for k, v in defaults.items()}
    if not chosen["repo"]:
        raise SystemExit("pass --repo: the checkout the worker builds in")
    try:
        started = spawn(effort, chosen["name"], chosen["role"], chosen["repo"], task=workqueue.task(item), worktree=chosen["worktree"])
    except SystemExit as e:
        # The item never left queued; it keeps why its start failed, so the next start (or the lead) can see it.
        bus.call("work.note", id=args.id, text=f"start failed: {e}")
        raise
    item = bus.call("work.running", id=args.id, worker=started["spawned"])
    effort.log("work-started", item=item["id"], piece=item["piece"], agent=started["spawned"])
    out({**started, "item": item["id"], "state": item["state"]})


def dev_member(effort: Effort, agent: str) -> dict:
    member = effort.roster.get(agent)
    if not member or member.get("role", "dev") != "dev":
        raise SystemExit(f"{agent} is not a Repo Agent on the Roster")
    return member


def cmd_quality_review(args):
    effort = Effort.current(args.effort)
    lead = dev_member(effort, args.agent)
    name = agent_name(effort.slug, Path(lead["repo"]).name, "quality")
    for stale in (quality.REVIEW_JSON, quality.REVIEW_HTML):
        (Path(lead["cwd"]) / stale).unlink(missing_ok=True)
    member = effort.roster.get(name)
    if member and herdr.agent_by_pane(member["pane_id"]):
        # A fresh session per review, so the last review's context never colors this one.
        if agents.status(name) not in ("idle", "done"):
            raise SystemExit(f"{name} is still {agents.status(name)}; let it finish first")
        pane = member["pane_id"]
        ending.end(pane)
        start_in_pane(effort, name, pane, "claude", "quality", lead=args.agent, cwd=lead["cwd"])
    else:
        effort.discharge(name)
        pane = herdr.split(lead["pane_id"], lead["cwd"])
        start_in_pane(effort, name, pane, "claude", "quality", lead=args.agent, cwd=lead["cwd"])
        effort.enlist(name, pane_id=pane, repo=lead["repo"], cwd=lead["cwd"], mode=lead.get("mode"), role="quality", kind="claude", lead=args.agent)
    messages.brief(name, "Run the improve-codebase-architecture skill now (Skill tool) with the instructions in your role file, roles/quality.md.")
    effort.log("quality_review", agent=args.agent, reviewer=name)
    out({"reviewer": name, "pane": pane, "repo": issues.repo_key(lead["repo"]), "writes": str(Path(lead["cwd"]) / quality.REVIEW_JSON)})


def cmd_quality_merged(args):
    effort = Effort.current(args.effort)
    lead = dev_member(effort, args.agent)
    out(quality.merged(effort, lead["repo"], lead["cwd"]))


def cmd_quality_due(args):
    effort = Effort.current(args.effort)
    data = quality.state(effort)
    rows = []
    for name, member in effort.roster.items():
        if member.get("role", "dev") == "dev" and member.get("repo"):
            entry = data.get(issues.repo_key(member["repo"]), {})
            rows.append({"agent": name, "repo": issues.repo_key(member["repo"]), "due": quality.is_due(entry), "merged_since": entry.get("merged_since", 0), "reviewed_at": entry.get("reviewed_at")})
    out(rows)


def cmd_quality_post(args):
    effort = Effort.current(args.effort)
    lead = dev_member(effort, args.agent)
    result = quality.post(effort, lead["repo"], lead["cwd"], args.agent)
    effort.log("quality_posted", agent=args.agent, **result)
    out(result)


def cmd_web(args):
    if args.action == "pair":
        return out({"code": web.new_pairing_code(), "url": web.public_url(args.port) + "pair", "expires_minutes": web.CODE_MINUTES})
    if args.action == "revoke":
        web.revoke_sessions()
        return out("every paired phone is signed out")
    if args.action == "serve":
        return web.serve(args.port, args.local)
    if args.action == "follow":
        return web.follow(seconds=args.seconds)
    if args.action == "restart":
        return out(web.restart(wait=args.wait))
    out(web.start(args.port, args.local) if args.action == "start" else web.stop(args.port, args.wait))


def cmd_log(args):
    Effort.current(args.effort).log(args.event, text=" ".join(args.text))


def cmd_journal(args):
    for entry in Effort.current(args.effort).journal(args.limit):
        out(json.dumps(entry))


def cmd_set(args):
    effort = Effort.current(args.effort)
    effort.update_settings(**{args.key: json.loads(args.value)})
    effort.log("setting", key=args.key, value=args.value)
    out(effort.settings)


def cmd_archetypes(args):
    out(sorted(p.name for p in ARCHETYPES.iterdir() if p.is_dir()))


def cmd_save_archetype(args):
    out(f"saved {Effort.current(args.effort).save_archetype(args.name)}")


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="coord")
    p.add_argument("--effort", help="Effort slug; defaults to COORD_EFFORT")
    p.add_argument("--harness", action="store_true", help="act on the Harness page (the Harness Agent's work) instead, for report, hold, decide, note, resolve, journal, land")
    p.add_argument("--architect", action="store_true", help="act on the Architect page (the Architect's own work) instead, for report, hold, decide, note, resolve, journal")
    p.add_argument("--maintenance", metavar="SLUG", help="act on a Maintenance Effort (the Maintainer's system work) instead, for report, hold, decide, note, resolve, journal")
    sub = p.add_subparsers(required=True)

    def add(name, fn, help):
        s = sub.add_parser(name, help=help)
        s.set_defaults(fn=fn)
        return s

    s = add("new", cmd_new, "create an Effort and launch its Coordinator")
    s.add_argument("slug")
    s.add_argument("--archetype", default="default")
    s.add_argument("--no-launch", action="store_true")
    s.add_argument("--brief", help="Sean's opening words, sent as the Coordinator's first prompt")
    s.add_argument("--adopt", nargs="+", metavar="PANE", help="existing Sessions the Coordinator takes over (from discover)")

    s = add("plan", cmd_plan, "Plans by a Planning Agent: new, resume, check, list, ask, answer, lesson, guidance, tell, handoff, route, done")
    psub = s.add_subparsers(dest="action", required=True)
    pp = psub.add_parser("new", help="Overwatcher: open a Planner for a new Plan, reached by Remote Control as planner-SLUG")
    pp.add_argument("slug")
    pp.add_argument("--title")
    pp.add_argument("--brief", help="Sean's opening words")
    for action, text in (("resume", "Overwatcher: reopen a Plan's Planner"), ("check", "validate a Plan's data and say what blocks handoff"),
                         ("handoff", "Planner: hand an approved Plan to the Overwatcher; the Planner exits when its turn ends"),
                         ("done", "Overwatcher: mark a Plan done once every piece is delivered")):
        psub.add_parser(action, help=text).add_argument("slug")
    psub.add_parser("list", help="every Plan: status, open questions, and where each piece was routed")
    pp = psub.add_parser("ask", help="Planner: ask the Overwatcher a question; the answer comes back as OW>PLAN")
    pp.add_argument("slug")
    pp.add_argument("text")
    pp = psub.add_parser("guidance", help="Planner: send Sean's direction meant for every future Planner to the Overwatcher, quoting him")
    pp.add_argument("slug")
    pp.add_argument("text")
    pp = psub.add_parser("tell", help="Overwatcher: send a Planner a message, such as that its guidance landed; resumes it if needed")
    pp.add_argument("slug")
    pp.add_argument("text")
    pp = psub.add_parser("answer", help="Overwatcher: answer a Planner's question")
    pp.add_argument("slug")
    pp.add_argument("qid")
    pp.add_argument("text")
    pp = psub.add_parser("lesson", help="Overwatcher: record a lesson from execution on a Plan")
    pp.add_argument("slug")
    pp.add_argument("text")
    pp = psub.add_parser("review", help="Architect: record your verdict on a Plan as it stands; handoff and route need it accepted")
    pp.add_argument("slug")
    pp.add_argument("verdict", help="accepted or changes")
    pp.add_argument("note", help="why, in a sentence")
    pp = psub.add_parser("route", help="Overwatcher: send a piece to the Maintainer (system) or a Coordinator as Orders (repo)")
    pp.add_argument("slug")
    pp.add_argument("piece")
    pp.add_argument("--to", required=True, help="maintainer, an Effort slug, or new:SLUG for a new Effort")
    pp.add_argument("--priority", default="other", help="its band in the Maintainer's Work Queue: bus, web, or other")
    s = add("stop", cmd_stop, "Overwatcher: exit an Effort's Coordinator cleanly (held while it shows a Dialog); its Effort stays for launch")
    s.add_argument("slug")
    s = add("launch", cmd_launch, "start or resume an Effort's Coordinator")
    s.add_argument("slug")
    s.add_argument("--brief", help="first prompt for the Coordinator")

    add("efforts", cmd_efforts, "list Efforts and whether each Coordinator is running")
    add("status", cmd_status, "Roster with live states and confidence")
    add("discover", cmd_discover, "live agents no Effort or the Overwatcher has claimed, one line each")

    s = add("attach", cmd_attach, "put existing herdr agents on the Roster and check in with each")
    s.add_argument("targets", nargs="+", help="pane ids or agent names")
    s.add_argument("--role", help="Roster role; dev by default, harness on the Harness page")
    s.add_argument("--name")

    s = add("spawn", cmd_spawn, "start a new agent in a repo, on main or a worktree")
    s.add_argument("repo", nargs="?", default=".")
    s.add_argument("--worktree", metavar="BRANCH")
    s.add_argument("--base")
    s.add_argument("--role", help="Roster role; dev by default, harness on the Harness page")
    s.add_argument("--for", dest="for_agent", metavar="AGENT", help="Review Agent: share this agent's checkout")
    s.add_argument("--name")
    s.add_argument("--kind", default="claude")
    s.add_argument("--task", help="the agent's Task, its opening message (required, or --task-file)")
    s.add_argument("--task-file", metavar="PATH", help="a file holding the agent's Task")

    s = add("brief", cmd_brief, "compact state of an agent: its open Dialog, or its last message")
    s.add_argument("agent")
    s.add_argument("--limit", type=int, default=agents.SAID_LIMIT)

    s = add("rehome", cmd_rehome, "move an agent's pane into the Herdr workspace that holds its checkout, as a new tab; it keeps running")
    s.add_argument("agent")

    s = add("close-pane", cmd_close_pane, "close a leftover bare-shell pane on the Roster or released from it; refuses while anything runs in it")
    s.add_argument("target", help="Roster name or pane id")

    s = add("jobs", cmd_jobs, "the web server's jobs as the bus holds them; --prune drops entries for jobs no longer in the registry")
    s.add_argument("--prune", action="store_true")

    s = add("throttle", cmd_throttle, "the Throttle's History of machine and per-agent resource use: start, stop, status, timeline, sample, record")
    s.add_argument("action", choices=["start", "stop", "status", "timeline", "sample", "record", "limits", "priorities"])
    s.add_argument("--set", action="append", metavar="SECTION.KEY=VALUE", help="for limits: try a limit without changing throttle.toml, e.g. hard.swap={\"pct\":0}")
    s.add_argument("--day", help="YYYY-MM-DD in local time; default today")
    s.add_argument("--since", help="HH:MM local time")
    s.add_argument("--every", type=int, default=5, help="minutes per timeline line")
    s = add("doing", cmd_doing, "an agent sets its own short status, shown after its Herdr state on its Web Page card")
    s.add_argument("text")
    s = add("talks-to", cmd_talks_to, "the agents an agent may talk to on the bus (default: this one), each with how they are related")
    s.add_argument("agent", nargs="?")
    s = add("send", cmd_send, "send a message on the bus to an agent you talk to (an agent ID, or lead); --expect MINUTES waits for a reply; "
                              "--urgent wakes an agent you lead at once, even while it works")
    s.add_argument("--expect", type=float)
    s.add_argument("--urgent", action="store_true")
    s.add_argument("to")
    s.add_argument("text", nargs="+")
    s = add("inbox", cmd_inbox, "this agent's unread messages on the bus, marked read as shown; --all for read ones too")
    s.add_argument("--all", action="store_true")
    s = add("ack", cmd_ack, "acknowledge a wake-up from the bus (reading the inbox acknowledges it too)")
    s.add_argument("wake", nargs="?")
    add("wake", cmd_wake, "one pass of the bus's waker: wake agents with unread messages, raise missed wake-ups")
    add("shutdown", cmd_shutdown, "shut the whole system down: mark every running agent to come back, end its Session, stop the web server")
    s = add("start", cmd_start, "start the whole system: the web server and bus, then every agent back at work, resuming its Session")
    s.add_argument("--port", type=int, default=web.PORT)
    add("restart-overwatcher", cmd_restart_overwatcher, "Overwatcher: once this turn ends, exit and resume its own Session in its own pane, picking up .mcp.json and its bus tools")
    s = add("failures", cmd_failures, "open Failures on the bus: what went wrong with an agent, or an overdue reply; --all for closed ones too")
    s.add_argument("--all", action="store_true")
    s = add("runs", cmd_runs, "long tool calls (runs r<N>): id, tool, key, caller, state, last step, and age; --live for only those still running or overdue")
    s.add_argument("--live", action="store_true")
    s = add("failure-close", cmd_failure_close, "close Failures sent to you, saying what you did: `failure-close f12 note`, many with "
            "`failure-close f12,f14 note` or a range `failure-close f12-f66 note`, or every open one about an agent with `--agent A [--kind K] note`")
    s.add_argument("--agent")
    s.add_argument("--kind")
    s.add_argument("id")
    s.add_argument("note", nargs="+")
    s = add("model", cmd_model, "the model each role launches with; `model <role> <model>` changes it (Sean's choice) and switches its running agents")
    s.add_argument("role", nargs="?")
    s.add_argument("model", nargs="?")
    s = add("repair", cmd_repair, "repair tools, the same as the bus MCP tools: agents_check, adopt, retire, settle, effort_check, page_remove, worker_diff, ready_check, ready_clear, ready_approve")
    rsub = s.add_subparsers(dest="tool", required=True)
    rsub.add_parser("agents_check", help="agents needing repair (no bus identity or tools, no claimed Session, a lead that left), each with its fix")
    rsub.add_parser("adopt", help="restart a Session that predates the bus in its pane, resuming it, with its bus identity and MCP tools").add_argument("agent")
    r = rsub.add_parser("worker_diff", help="a worker's branch head, commits, diff stat, changed and uncommitted files against main; --file adds one file's diff")
    r.add_argument("agent")
    r.add_argument("--file", help="a changed file whose diff to show")
    rsub.add_parser("ready_check", help="before reporting ready to land: refused unless the worktree is clean, on its branch, not mid-rebase, "
                    "and on top of local main; prints the head and commits to paste").add_argument("agent", nargs="?")
    r = rsub.add_parser("ready_clear", help="lift a worker's ready mark, which freezes its worktree until its land runs; the worker is told why")
    r.add_argument("agent")
    r.add_argument("why")
    r = rsub.add_parser("ready_approve", help="the worker's lead approves it to land at the head it is marked ready at; land takes that head and its commits")
    r.add_argument("agent")
    r.add_argument("head")
    r = rsub.add_parser("retire", help="close a landed or released worker: Claude exits, pane closes, worktree removed, branch deleted; needs no land")
    r.add_argument("agent")
    r.add_argument("--why", help="needed when it still runs a Work Queue item, which this closes")
    r = rsub.add_parser("settle", help="an agent whose lead left its Lifecycle: give it a new lead (default the Overwatcher), stop it, or retire it")
    r.add_argument("agent")
    r.add_argument("--action", choices=("lead", "stop", "retire"))
    r.add_argument("--lead")
    r = rsub.add_parser("effort_check", help="check an Effort's state (slug, maintenance:<slug>, harness:, architect:, or overwatch); --restore puts back what it can")
    r.add_argument("effort_token", metavar="effort")
    r.add_argument("--restore", action="store_true", default=None)
    r = rsub.add_parser("page_remove", help="remove an Effort or Maintenance Effort page made by mistake (slug or maintenance:<slug>); "
                        "refused while it has a Roster, an open Decision, a running agent, or an open Work Queue item")
    r.add_argument("effort_token", metavar="effort")
    r.add_argument("why")
    s = add("instruct", cmd_instruct, "Overwatcher: an instruction the agent can trust as yours or Sean's; the bus marks it verified, from you")
    s.add_argument("agent")
    s.add_argument("text", nargs="+")
    add("paused", cmd_paused, "whether the whole system is paused, and every Effort Sean has paused or stopped")
    add("where", cmd_where, "who runs where, from the bus: every agent with its role, Effort, lead, pane, checkout, and Session")
    add("whoami", cmd_whoami, "this agent's own record on the bus, found by the token it was launched with")
    s = add("bus-import-check", cmd_bus_import_check, "dry run, reading only: what the bus's one-time import would take from the main checkout's tmp/ and move aside")
    s.add_argument("--tmp", help="another tmp/ folder to check")
    s = add("link", cmd_link, "the Web Page link to this Effort's card, or with --plan to a Plan; share it whenever pointing Sean at the page")
    s.add_argument("--plan")
    s = add("hold", cmd_hold, "hold an Effort for a named reason to wait (missing protection, an open design, Sean's pause); --clear resumes it")
    s.add_argument("reason", nargs="?")
    s.add_argument("--clear", action="store_true")
    s = add("pause", cmd_pause, "Sean has paused work, the whole system or one Effort (its token): nothing paused is woken or routed to until resume")
    s.add_argument("slug", nargs="?")
    s = add("resume", cmd_resume, "end a pause, of the whole system or one Effort: Wake-Ups, routing, and Watcher reminders come back")
    s.add_argument("slug", nargs="?")
    s = add("rotate", cmd_rotate, "replace an idle agent's long-running Session with a fresh one, briefed from a Handoff Note")
    s.add_argument("agent")
    s.add_argument("--force", action="store_true", help="allow unsaved work, only if the Handoff Note lists every file")

    s = add("checkin", cmd_checkin, "ask an agent for a short check-in and return it")
    s.add_argument("agent")

    s = add("tell", cmd_tell, "send a message to an agent through the bus, which wakes it; resumes a reaped agent first; --expect MINUTES waits for a reply")
    s.add_argument("--expect", type=float)
    s.add_argument("agent")
    s.add_argument("text", nargs="+")

    s = add("tell-overwatch", cmd_tell_overwatch, "Coordinator: send a message to the Overwatcher")
    s.add_argument("text", nargs="+")

    s = add("approve", cmd_approve, "approve an agent's open permission or folder-trust Dialog")
    s.add_argument("agent")

    s = add("choose", cmd_choose, "pick an option (number or label) in an agent's question Dialog, or type free text")
    s.add_argument("agent")
    s.add_argument("option")

    s = add("reply", cmd_reply, "gate a drafted reply through Jev: send it, or file it for Sean")
    s.add_argument("--agent", required=True)
    s.add_argument("--request", required=True)
    s.add_argument("--draft", required=True)
    s.add_argument("--category")

    add("pending", cmd_pending, "questions waiting on Sean")

    s = add("resolve", cmd_resolve, "close a pending question: deliver the answer to its agent if it is on the Roster, record the Precedent if gated")
    s.add_argument("id")
    s.add_argument("--answer", help="Sean's answer or the outcome; omit when Sean approved the draft as is")
    s.add_argument("--agreed", action="store_true", help="Sean's answer matches the draft in substance")

    s = add("force-close", cmd_force_close, "Overwatcher: close a stuck Decision in any Effort without delivering anything, recorded in its Journal")
    s.add_argument("slug", help="the Effort, or maintenance:<slug> for a Maintenance Effort")
    s.add_argument("id", help="the Decision, q<N>")
    s.add_argument("--reason", required=True, help="why it is closed this way, for the Journal")

    s = add("decide", cmd_decide, "post a Decision for Sean to the Web Page and pending; returns its id")
    s.add_argument("--agent", help="the agent this is about; it gets the answer. Omit for a Decision of the Coordinator's own")
    s.add_argument("--repo", help="the repo it is in; defaults to the agent's Roster repo")
    s.add_argument("--about", required=True, help="plain words: what the agent, or the Coordinator, is working on")
    s.add_argument("--change", help="for a PR, merge, or push: what the change contains and where it goes")
    s.add_argument("--context", required=True, help="plain words: what this is, and what each choice does")
    s.add_argument("--background", required=True, help="plain words: what led to this question and what Sean needs to know to answer it from the Web Page")
    s.add_argument("--choice", action="append", help="repeat once per choice")

    s = add("quality", None, "periodic whole-codebase Quality Reviews per repo, posted to Sean's Web Page")
    qsub = s.add_subparsers(required=True)
    q = qsub.add_parser("review", help="start a fresh Quality Agent on a Repo Agent's checkout")
    q.set_defaults(fn=cmd_quality_review)
    q.add_argument("agent", help="the Repo Agent whose repo to review")
    q = qsub.add_parser("merged", help="count a merged PR in a Repo Agent's repo; says when a review is due")
    q.set_defaults(fn=cmd_quality_merged)
    q.add_argument("agent")
    q = qsub.add_parser("due", help="each Repo Agent's repo and whether a review is due (3 merged PRs or a day)")
    q.set_defaults(fn=cmd_quality_due)
    q = qsub.add_parser("post", help="read the Quality Agent's tmp/quality-review.json and post every recommendation as a Decision, by rating")
    q.set_defaults(fn=cmd_quality_post)
    q.add_argument("agent", help="the Repo Agent who would do accepted refactors")

    s = add("harness", None, "Overwatcher: the Harness Agent, which changes or audits skills and config (harness/, install.toml); its work shows on the Harness page")
    hsub = s.add_subparsers(required=True)
    h = hsub.add_parser("start", help="start a Harness Agent in its own worktree with a task; land it with `--harness land harness-<slug>`")
    h.set_defaults(fn=cmd_harness_start)
    h.add_argument("slug", help="a few words naming the task; the agent is harness-<slug> on branch harness/<slug>")
    h.add_argument("task", nargs="+", help="what to add or change")
    h = hsub.add_parser("audit", help="start a Harness Agent on a full audit report of harness/ and install.toml, by roles/harness-audit.md")
    h.set_defaults(fn=cmd_harness_audit)
    h = hsub.add_parser("check", help="audit and reset, only when asked: put back drift from the manifest and post every unknown skill or plugin as a Decision on the Harness page")
    h.set_defaults(fn=cmd_harness_check)
    h = hsub.add_parser("settle", help="act on Sean's answers to those Decisions: Remove now; Adopt and Allow go to one Harness Agent Task")
    h.set_defaults(fn=cmd_harness_settle)
    h = hsub.add_parser("close", help="close a Harness Agent whose work is not landed, such as an audit; its findings are kept on the Harness page")
    h.set_defaults(fn=cmd_harness_close)
    h.add_argument("agent")

    s = add("architect", None, "Overwatcher: the Architect, which Sean talks to by Remote Control about the system's design; it owns the Design Document")
    asub = s.add_subparsers(required=True)
    a = asub.add_parser("start", help="queue a Task for the Architect on the Architect Queue, run by a fresh Architect without Remote Control; "
                                      "with no Task it refuses, since only Sean's Start meeting button opens a meeting")
    a.set_defaults(fn=cmd_architect_start)
    a.add_argument("task", nargs="*", help="what the Architect is to do")
    a = asub.add_parser("meet", help="open a meeting with Sean when he asks for one, the same as his Start meeting button")
    a.set_defaults(fn=cmd_architect_meet)
    a.add_argument("--interrupt", action="store_true", help="put a running Plan review back in the queue and start the meeting")
    a = asub.add_parser("stop", help="exit the Architect's Session cleanly; the next `architect start` is a fresh one")
    a.set_defaults(fn=cmd_architect_stop)
    a = asub.add_parser("save", help="the Architect: commit DESIGN.md alone on main and push it, so a Landing never meets it unsaved")
    a.set_defaults(fn=cmd_architect_save)
    a.add_argument("message", nargs="+", help="what changed in the design")

    s = add("issue", None, "Follow-Ups: side findings about a repo, unrelated to the Effort's goal, kept for later; never filed on GitHub")
    isub = s.add_subparsers(required=True)
    i = isub.add_parser("log", help="record a Follow-Up: a side finding unrelated to the Effort's goal; anything blocking or part of the Effort is fixed now, never logged")
    i.set_defaults(fn=cmd_issue_log)
    i.add_argument("--repo", help="the repo it is about; defaults to the agent's repo")
    i.add_argument("--title", required=True, help="plain words: what was found")
    i.add_argument("--details", required=True, help="plain words: what was seen, where, and how to reproduce it")
    i.add_argument("--agent", help="the agent that found it")
    i.add_argument("--branch", help="defaults to the agent's current branch")
    i.add_argument("--pr", help="the PR it showed up on, if any")
    i = isub.add_parser("list", help="Follow-Ups, oldest first")
    i.set_defaults(fn=cmd_issue_list)
    i.add_argument("--repo")
    i.add_argument("--open", action="store_true", help="only open Follow-Ups")
    i = isub.add_parser("close", help="close a Follow-Up once it is understood or fixed")
    i.set_defaults(fn=cmd_issue_close)
    i.add_argument("id")
    i.add_argument("--note", required=True, help="what was found or done")

    s = add("work", None, "a lead's Work Queue on the bus: pieces to build in priority order (bus, web, other), each queued, held, running, landed, or closed")
    wsub = s.add_subparsers(required=True)
    w = wsub.add_parser("add", help="add a piece to a queue, word for word, at the end of its priority band; an open duplicate is returned as it is")
    w.set_defaults(fn=cmd_work_add)
    w.add_argument("target", metavar="EFFORT", help="its Effort: a Maintenance Effort's slug for the Maintainer, else the Effort token")
    w.add_argument("piece", help="the piece's short name, used for its worker's name and worktree")
    w.add_argument("--text", help="the piece's text, word for word as routed")
    w.add_argument("--text-file", help="a file holding the piece's text")
    w.add_argument("--priority", default="other", help="bus, web, or other")
    w.add_argument("--lead", help="whose queue (default: yours; the Overwatcher names any lead)")
    w.add_argument("--note")
    w = wsub.add_parser("list", help="a queue in order: yours by default, every lead's for Sean")
    w.set_defaults(fn=cmd_work_list)
    w.add_argument("--lead")
    w.add_argument("--of", metavar="EFFORT", help="only one Effort's items, by its token")
    w.add_argument("--all", action="store_true", help="landed and closed items too")
    w = wsub.add_parser("move", help="move an item to a position inside its priority band, or change its priority")
    w.set_defaults(fn=cmd_work_move)
    w.add_argument("id")
    w.add_argument("--to", type=int, help="its position in the queue, 1 first")
    w.add_argument("--priority", help="bus, web, or other")
    w = wsub.add_parser("hold", help="hold an item for a named reason, or --clear its Hold")
    w.set_defaults(fn=cmd_work_hold)
    w.add_argument("id")
    w.add_argument("reason", nargs="*")
    w.add_argument("--clear", action="store_true")
    w = wsub.add_parser("start", help="spawn a queued item's worker with the item's text as its Task, in one call")
    w.set_defaults(fn=cmd_work_start)
    w.add_argument("id")
    w.add_argument("--repo", help="default for the Maintainer: this repo")
    w.add_argument("--worktree", help="default for the Maintainer: maint/<slug>-<piece>")
    w.add_argument("--name", help="default for the Maintainer: <slug>-<piece>")
    w.add_argument("--role")
    w = wsub.add_parser("close", help="close an open item that ends without a land, with why")
    w.set_defaults(fn=cmd_work_close)
    w.add_argument("id")
    w.add_argument("note", nargs="+", help="why it closes")
    w = wsub.add_parser("note", help="add a note to an item")
    w.set_defaults(fn=cmd_work_note)
    w.add_argument("id")
    w.add_argument("text", nargs="+")
    w.add_argument("--replaces", type=int, metavar="N", help="correct note N (1 first) instead of adding one; what it said is kept")

    s = add("report", None, "the Effort's overall status on Sean's Web Page: state, summary, and results; every report is kept")
    rsub = s.add_subparsers(required=True)
    r = rsub.add_parser("set", help="record the Effort's status; results carry over from the last report unless replaced or dropped")
    r.set_defaults(fn=cmd_report_set)
    r.add_argument("--state", required=True, choices=REPORT_STATES, help="working, blocked (on Sean), done, or abandoned (say why and what was left)")
    r.add_argument("--summary", required=True, help="one paragraph in plain engineering terms: where the Effort stands")
    r.add_argument("--short", help="a few words for the Web Page chip, after the Herdr state: Building p2, Waiting on Sean")
    r.add_argument("--link", nargs=2, action="append", metavar=("LABEL", "URL"), help="a result with a link: deployed URL, merged PR, release; repeat per result")
    r.add_argument("--fact", nargs=2, action="append", metavar=("LABEL", "VALUE"), help="a result without a link, such as a published package and version; repeat per result")
    r.add_argument("--drop", action="append", metavar="LABEL", help="remove a carried-over result that no longer holds")
    r = rsub.add_parser("show", help="the latest report, or the last N with --history N")
    r.set_defaults(fn=cmd_report_show)
    r.add_argument("--history", type=int, default=1)

    s = add("note", cmd_note, "reply to Sean on a pending Decision's web thread")
    s.add_argument("id")
    s.add_argument("text", nargs="+")

    s = add("web", cmd_web, "Overwatcher: Sean's Web Page. start (idempotent, in its own Herdr pane, recorded on the bus), stop, restart (stop then start, marked on the bus so no outage is reported), follow (event lines for Monitor), pair, revoke; serve runs it in the foreground")
    s.add_argument("action", nargs="?", choices=["start", "stop", "restart", "follow", "pair", "revoke", "serve"], default="start")
    s.add_argument("--port", type=int, default=web.PORT)
    s.add_argument("--local", action="store_true", help="localhost only, leave the tailscale serve rule alone (testing)")
    s.add_argument("--seconds", type=float, help="follow: stop after this many seconds, so a check of it ends by itself")
    s.add_argument("--wait", type=float, default=0, metavar="SECONDS", help="stop, restart: wait up to this long for a Landing or change to main under way to end, instead of being refused")

    s = add("read", cmd_read, "raw recent output of an agent; last resort when brief is not enough")
    s.add_argument("agent")
    s.add_argument("--lines", type=int, default=80)
    s.add_argument("--visible", action="store_true", help="read the visible screen; automatic when the agent is blocked")

    s = add("screen", cmd_screen, "an agent's visible screen and Herdr state, whatever its state (working, blocked, idle); never types")
    s.add_argument("agent")

    s = add("keys", cmd_keys, "raw keys to an agent's UI; last resort when approve/choose do not fit")
    s.add_argument("agent")
    s.add_argument("keys", nargs="+")

    s = add("release", cmd_release, "take an agent off the Roster")
    s.add_argument("agent")

    s = add("watch", cmd_watch, "Coordinator: one line per Roster agent event; auto-approves permission prompts")
    s.add_argument("--interval", type=float, default=3)

    s = add("overwatch", cmd_overwatch, "Overwatcher: one line per Coordinator event, plus its own Roster's events")
    s.add_argument("--interval", type=float, default=3)

    s = add("land", cmd_land, "Overwatcher: test a Maintainer's worktree, fast-forward the live checkout, and tell Coordinators what changed")
    s.add_argument("agent")
    s.add_argument("--head", help="optional: must equal the head the worker's lead approved with ready_approve, which land takes by itself")
    s.add_argument("--since", help="finish a landing that crashed after its fast-forward: install, push, route, log, and retire everything after this commit")

    add("contract", cmd_contract, "check the Tool Contract (tools.toml): every tool the Overwatcher needs; exits 1 if any is missing")

    s = add("install", cmd_install, "Overwatcher: apply install.toml from the main checkout (land runs it); --check only reports")
    s.add_argument("--check", action="store_true", help="report what would change and any drift; write nothing")

    s = add("label", cmd_label, "set a herdr tab to '<name> · <focus>' for an agent, or 'self' for your own tab")
    s.add_argument("agent", help="Roster agent name, or self")
    s.add_argument("text", nargs="*", help="3-5 words; empty resets to the bare name")

    add("maintainer", cmd_maintainer, "Overwatcher: ensure the Maintainer is running in its worktree, briefed")

    s = add("tell-coordinator", cmd_tell_coordinator, "Overwatcher: send a message to one Coordinator")
    s.add_argument("slug")
    s.add_argument("text", nargs="+")

    s = add("broadcast", cmd_broadcast, "Overwatcher: send a message to every running Coordinator (land does this for changes)")
    s.add_argument("text", nargs="+")

    s = add("log", cmd_log, "append a note to the Journal")
    s.add_argument("event")
    s.add_argument("text", nargs="+")

    s = add("journal", cmd_journal, "show recent Journal entries")
    s.add_argument("--limit", type=int, default=30)

    s = add("set", cmd_set, "change an Effort setting (value is JSON)")
    s.add_argument("key")
    s.add_argument("value")

    add("archetypes", cmd_archetypes, "list Archetypes")
    s = add("save-archetype", cmd_save_archetype, "save this Effort's Orders, Policy, Precedents and Lineup")
    s.add_argument("name")

    return p


def main():
    args = parser().parse_args()
    if getattr(args, "maintenance", None):
        args.effort = f"maintenance:{args.maintenance}"
    if getattr(args, "harness", False):
        args.effort = HARNESS_TOKEN
    if getattr(args, "architect", False):
        args.effort = ARCHITECT_TOKEN
    try:
        args.fn(args)
    except (agents.AgentError, herdr.HerdrError, system.LandError, install.InstallError, bus.Unanswered) as e:
        raise SystemExit(f"error: {e}")
