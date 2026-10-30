import argparse
import json
import os
import subprocess
from pathlib import Path

from coordinator import agents, gate, herdr, system, watch
from coordinator.effort import ARCHETYPES, ROOT, Effort, agent_name

WORKTREE_ADD = Path(
    os.environ.get("COORD_WORKTREE_ADD", "~/.claude/skills/seanodell-git-workflow/mise-tasks/worktree-add")
).expanduser()

def out(data) -> None:
    print(json.dumps(data, ensure_ascii=False, separators=(",", ":")) if not isinstance(data, str) else data)


def live_coordinator(effort: Effort) -> dict | None:
    name = agent_name("coord", effort.slug)
    pane = effort.settings.get("coordinator_pane")
    return next((a for a in herdr.agents() if a.get("name") == name or (pane and a["pane_id"] == pane)), None)


ADOPT = (
    "Take over these existing sessions Sean started: {targets}. Do not create panes or agents for them. Run `attach {targets}`; it checks in with each. "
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
    if "HERDR_WORKSPACE_ID" not in os.environ:
        raise SystemExit("launch from a session running inside Herdr")
    env = {"COORD_EFFORT": effort.slug, "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD": "1"}
    tab_id, pane_id = herdr.create_tab(os.environ["HERDR_WORKSPACE_ID"], str(ROOT), f"coord:{effort.slug}", env)
    claude_args = ["--remote-control", name, "-n", name, "--permission-mode", "auto", "--add-dir", str(effort.lessons_file().parent)]
    if session := effort.settings.get("session_id"):
        claude_args += ["--resume", session]
    herdr.start_agent(name, pane_id, "claude", claude_args)
    agent = herdr.agent_by_pane(pane_id) or {}
    effort.update_settings(
        coordinator_pane=pane_id,
        tab_id=tab_id,
        session_id=agent.get("agent_session", {}).get("value") or session,
    )
    opening = args.brief or ("You were restarted; pick up where the journal leaves off." if session else "Start up.")
    herdr.prompt(name, opening)
    effort.log("launched", pane_id=pane_id, resumed=bool(session), brief=args.brief)
    out(f"{name} running in {pane_id}; open it from the Claude app under Remote Control as {name}")


def cmd_efforts(args):
    rows = []
    for slug in Effort.all():
        effort = Effort(slug)
        live = live_coordinator(effort)
        rows.append({
            "slug": slug, "archetype": effort.settings.get("archetype"),
            "coordinator": live["agent_status"] if live else "stopped",
            "panel": herdr.panel_name(live["pane_id"]) if live else None,
        })
    out(rows)


def cmd_status(args):
    effort = Effort.current(args.effort)
    snap = herdr.snapshot()
    live = {a["pane_id"]: a for a in snap["agents"]}
    panels = herdr.panel_names(snap)
    rows = []
    for name, e in effort.roster.items():
        agent = live.get(e.get("pane_id"), {})
        rows.append({"name": name, "status": agent.get("agent_status", "gone"), "panel": panels.get(e.get("pane_id")), **e})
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
    panels = herdr.panel_names(snap)
    out([
        f"{a['pane_id']} {a['agent_status']} \"{panels[a['pane_id']]}\" {a['cwd'].replace(home, '~')} | {a.get('terminal_title_stripped', '')}"
        for a in snap["agents"]
        if a["pane_id"] not in claimed
    ])


def git_root(path: str) -> str:
    proc = subprocess.run(["git", "-C", path, "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    return proc.stdout.strip() if proc.returncode == 0 else path


def cmd_attach(args):
    effort = Effort.current(args.effort)
    if args.name and len(args.targets) > 1:
        raise SystemExit("--name only works with a single target")
    snap = herdr.snapshot()
    live, panels = snap["agents"], herdr.panel_names(snap)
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
        known_as = panels.get(agent["pane_id"])
        herdr.rename_agent(agent["pane_id"], name)
        pane_id, origin = herdr.isolate(agent["pane_id"], name)
        origin["name"] = agent.get("name")
        effort.enlist(name, pane_id=pane_id, repo=repo, cwd=agent["cwd"], mode="attached", role=args.role, kind=agent["agent"], brief=args.brief, known_as=known_as, origin=origin)
        report = {**agents.checkin(name), "known_as": known_as, "panel": herdr.panel_name(pane_id)}
        effort.log("checkin", **report)
        reports.append(report)
    out(reports)


def cmd_spawn(args):
    effort = Effort.current(args.effort)
    roster = effort.roster
    if args.role != "dev" and args.for_agent:
        lead = roster[args.for_agent]
        repo, cwd, mode = lead["repo"], lead["cwd"], lead["mode"]
        pane_id = herdr.split(lead["pane_id"], cwd)
    else:
        repo = git_root(args.repo)
        label = f"{effort.slug}:{Path(repo).name}"
        if args.worktree:
            cmd = ["mise", "run", str(WORKTREE_ADD), repo, args.worktree, *([args.base] if args.base else [])]
            cwd = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.strip().splitlines()[-1]
            _, pane_id = herdr.open_worktree(repo, cwd, f"{label}:{args.worktree}")
            mode = f"worktree:{args.worktree}"
        else:
            cwd, mode = repo, "main"
            _, pane_id = herdr.create_workspace(repo, label)
    name = args.name or agent_name(effort.slug, Path(repo).name, *([args.role] if args.role != "dev" else []))
    if name in roster:
        raise SystemExit(f"{name} is already on the roster; pass --name")
    try:
        herdr.start_agent(name, pane_id, args.kind, effort.settings.get("agent_args", ["--permission-mode", "auto"]))
    except herdr.HerdrError as e:
        if "agent_not_ready" not in str(e):
            raise
        agents.approve(pane_id)
        herdr.call("agent", "wait", pane_id, "--timeout", "60000")
        herdr.rename_agent(pane_id, name)
    effort.enlist(name, pane_id=pane_id, repo=repo, cwd=cwd, mode=mode, role=args.role, kind=args.kind, brief=args.brief, lead=args.for_agent)
    herdr.label_tab(pane_id, name)
    if args.brief:
        herdr.prompt(name, (ROOT / args.brief).read_text())
    out({"spawned": name, "pane": pane_id, "cwd": cwd, "briefed": bool(args.brief)})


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
        for_agent=None, name="maintainer", kind="claude", brief="roles/maintainer.md",
    ))


def cmd_tell(args):
    effort = Effort.current(args.effort)
    text = " ".join(args.text)
    result = agents.deliver(args.agent, text)
    effort.log("told", agent=args.agent, **result)
    out(result)


def cmd_tell_overwatch(args):
    effort = Effort.current(args.effort)
    pane = system.overwatch_pane(herdr.snapshot())
    if not pane:
        raise SystemExit("no live Overwatch session found")
    text = " ".join(args.text)
    result = agents.deliver(pane, f"From coord-{effort.slug}: {text}")
    effort.log("told-overwatch", text=text, pane=pane)
    out({**result, "overwatch": pane})


def cmd_brief(args):
    out(agents.brief(args.agent, args.limit))


def cmd_checkin(args):
    result = {**agents.checkin(args.agent), "panel": herdr.panel_name(args.agent)}
    Effort.current(args.effort).log("checkin", **result)
    out(result)


def cmd_land(args):
    effort = Effort.current(args.effort)
    result = system.land(effort.roster[args.agent]["cwd"])
    if message := system.rollout(result["changed"], result["commits"]):
        result["broadcast"] = system.broadcast(message)
    effort.log("landed", agent=args.agent, **result)
    out(result)


def cmd_tell_coordinator(args):
    effort = Effort.current(args.effort)
    if args.slug not in Effort.all():
        raise SystemExit(f"no effort named {args.slug}")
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
    result = agents.approve(args.agent)
    effort.log("approved", agent=args.agent, **result)
    out(result)


def cmd_choose(args):
    effort = Effort.current(args.effort)
    result = agents.choose(args.agent, args.option)
    effort.log("chose", agent=args.agent, **result)
    out(result)


def cmd_read(args):
    out(herdr.read(args.agent, args.lines))


def cmd_keys(args):
    effort = Effort.current(args.effort)
    herdr.send_keys(args.agent, args.keys)
    effort.log("keys", agent=args.agent, keys=args.keys)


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
        return out(f"released {args.agent}; its pane is back in its original tab as {herdr.panel_name(pane_id)!r}")
    effort.discharge(args.agent)
    out(f"released {args.agent} from the roster; its pane is untouched")


def cmd_watch(args):
    watch.run(Effort.current(args.effort), args.interval)


def cmd_overwatch(args):
    watch.run_overwatch(args.interval)


def cmd_reply(args):
    effort = Effort.current(args.effort)
    verdict = gate.decide(effort, args.agent, args.request, args.draft, args.category)
    if verdict["auto"]:
        out({"sent": agents.deliver(args.agent, args.draft), "gate": verdict})
        return
    pid = effort.add_pending(agent=args.agent, request=args.request, draft=args.draft, category=verdict["category"], reason=verdict["reason"])
    out({"escalate": pid, "gate": verdict})


def cmd_pending(args):
    out(Effort.current(args.effort).pending)


def cmd_resolve(args):
    effort = Effort.current(args.effort)
    item = effort.pop_pending(args.id)
    answer = args.answer or item["draft"]
    agreed = args.answer is None or args.agreed
    sent = agents.deliver(item["agent"], answer)
    effort.add_precedent(item["category"], item["request"], item["draft"], answer, agreed)
    out({"sent": sent, "agreed": agreed, "confidence": effort.confidence()[item["category"]]})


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


def main():
    p = argparse.ArgumentParser(prog="coord")
    p.add_argument("--effort", help="effort slug; defaults to COORD_EFFORT")
    sub = p.add_subparsers(required=True)

    def add(name, fn, help):
        s = sub.add_parser(name, help=help)
        s.set_defaults(fn=fn)
        return s

    s = add("new", cmd_new, "create an effort and launch its coordinator")
    s.add_argument("slug")
    s.add_argument("--archetype", default="default")
    s.add_argument("--no-launch", action="store_true")
    s.add_argument("--brief", help="Sean's opening words, sent as the coordinator's first prompt")
    s.add_argument("--adopt", nargs="+", metavar="PANE", help="existing sessions the coordinator takes over (from discover)")

    s = add("launch", cmd_launch, "start or resume an effort's coordinator session")
    s.add_argument("slug")
    s.add_argument("--brief", help="first prompt for the coordinator")

    add("efforts", cmd_efforts, "list efforts and whether each coordinator is running")
    add("status", cmd_status, "roster with live states and confidence")
    add("discover", cmd_discover, "live agents no effort or Overwatch has claimed, one line each")

    s = add("attach", cmd_attach, "put existing herdr agents on the roster and check in with each")
    s.add_argument("targets", nargs="+", help="pane ids or agent names")
    s.add_argument("--role", default="dev")
    s.add_argument("--name")
    s.add_argument("--brief", help="path to a role brief, e.g. roles/security.md")

    s = add("spawn", cmd_spawn, "start a new agent in a repo, on main or a worktree")
    s.add_argument("repo", nargs="?", default=".")
    s.add_argument("--worktree", metavar="BRANCH")
    s.add_argument("--base")
    s.add_argument("--role", default="dev")
    s.add_argument("--for", dest="for_agent", metavar="AGENT", help="reviewer: share this agent's checkout")
    s.add_argument("--name")
    s.add_argument("--kind", default="claude")
    s.add_argument("--brief")

    s = add("brief", cmd_brief, "compact state of an agent: its open dialog, or its last message")
    s.add_argument("agent")
    s.add_argument("--limit", type=int, default=agents.SAID_LIMIT)

    s = add("checkin", cmd_checkin, "ask an agent for a short status report and return it")
    s.add_argument("agent")

    s = add("tell", cmd_tell, "send a message to an agent (answers its open question dialog if any)")
    s.add_argument("agent")
    s.add_argument("text", nargs="+")

    s = add("tell-overwatch", cmd_tell_overwatch, "coordinator: send a message to the Overwatch session")
    s.add_argument("text", nargs="+")

    s = add("approve", cmd_approve, "approve an agent's open permission or folder-trust dialog")
    s.add_argument("agent")

    s = add("choose", cmd_choose, "pick an option (number or label) in an agent's question dialog, or type free text")
    s.add_argument("agent")
    s.add_argument("option")

    s = add("reply", cmd_reply, "gate a drafted reply through Jev: send it, or file it for Sean")
    s.add_argument("--agent", required=True)
    s.add_argument("--request", required=True)
    s.add_argument("--draft", required=True)
    s.add_argument("--category")

    add("pending", cmd_pending, "questions waiting on Sean")

    s = add("resolve", cmd_resolve, "deliver Sean's answer to a pending question and record the precedent")
    s.add_argument("id")
    s.add_argument("--answer", help="Sean's answer; omit when Sean approved the draft as is")
    s.add_argument("--agreed", action="store_true", help="Sean's answer matches the draft in substance")

    s = add("read", cmd_read, "raw recent output of an agent; last resort when brief is not enough")
    s.add_argument("agent")
    s.add_argument("--lines", type=int, default=80)

    s = add("keys", cmd_keys, "raw keys to an agent's UI; last resort when approve/choose do not fit")
    s.add_argument("agent")
    s.add_argument("keys", nargs="+")

    s = add("release", cmd_release, "take an agent off the roster")
    s.add_argument("agent")

    s = add("watch", cmd_watch, "coordinator: one line per roster agent event; auto-approves permission prompts")
    s.add_argument("--interval", type=float, default=3)

    s = add("overwatch", cmd_overwatch, "Overwatch: one line per coordinator event, plus its own roster's events")
    s.add_argument("--interval", type=float, default=3)

    s = add("land", cmd_land, "Overwatch: test a maintainer's worktree, fast-forward the live checkout, and tell coordinators what changed")
    s.add_argument("agent")

    s = add("label", cmd_label, "set a herdr tab to '<name> · <focus>' for an agent, or 'self' for your own tab")
    s.add_argument("agent", help="roster agent name, or self")
    s.add_argument("text", nargs="*", help="3-5 words; empty resets to the bare name")

    add("maintainer", cmd_maintainer, "Overwatch: ensure the maintainer agent is running in its worktree, briefed")

    s = add("tell-coordinator", cmd_tell_coordinator, "Overwatch: send a message to one coordinator")
    s.add_argument("slug")
    s.add_argument("text", nargs="+")

    s = add("broadcast", cmd_broadcast, "Overwatch: send a message to every running coordinator (land does this for changes)")
    s.add_argument("text", nargs="+")

    s = add("log", cmd_log, "append a note to the journal")
    s.add_argument("event")
    s.add_argument("text", nargs="+")

    s = add("journal", cmd_journal, "show recent journal entries")
    s.add_argument("--limit", type=int, default=30)

    s = add("set", cmd_set, "change an effort setting (value is JSON)")
    s.add_argument("key")
    s.add_argument("value")

    add("archetypes", cmd_archetypes, "list archetypes")
    s = add("save-archetype", cmd_save_archetype, "save this effort's orders, policy, precedents and lineup")
    s.add_argument("name")

    args = p.parse_args()
    try:
        args.fn(args)
    except (agents.AgentError, herdr.HerdrError, system.LandError) as e:
        raise SystemExit(f"error: {e}")
