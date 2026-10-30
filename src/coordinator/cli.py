import argparse
import json
import os
import subprocess
from pathlib import Path

from coordinator import gate, herdr, watch
from coordinator.effort import ARCHETYPES, ROOT, Effort, agent_name

WORKTREE_ADD = Path(
    os.environ.get("COORD_WORKTREE_ADD", "~/.claude/skills/seanodell-git-workflow/mise-tasks/worktree-add")
).expanduser()

BOOT = """You are the coordinator for effort "{slug}". Load the `coordinate` skill now and follow it.
Your effort's files are in tmp/efforts/{slug}/. COORD_EFFORT={slug} is set in your environment."""


def out(data) -> None:
    print(json.dumps(data, indent=2) if not isinstance(data, str) else data)


def cmd_new(args):
    effort = Effort.create(args.slug, args.archetype)
    out(f"created {effort.dir}")
    if not args.no_launch:
        cmd_launch(args)


def cmd_launch(args):
    effort = Effort.current(args.slug)
    name = agent_name("coord", effort.slug)
    live = next((a for a in herdr.agents() if a.get("name") == name), None)
    if live:
        return out(f"{name} already running in {live['pane_id']}")
    workspace_id, pane_id = herdr.create_workspace(str(ROOT), f"coord:{effort.slug}", {"COORD_EFFORT": effort.slug})
    claude_args = ["--remote-control", name, "-n", name, "--permission-mode", "auto"]
    if session := effort.settings.get("session_id"):
        claude_args += ["--resume", session]
    else:
        claude_args += ["--append-system-prompt", BOOT.format(slug=effort.slug)]
    herdr.start_agent(name, pane_id, "claude", claude_args)
    agent = herdr.agent_by_pane(pane_id) or {}
    effort.update_settings(
        coordinator_pane=pane_id,
        workspace_id=workspace_id,
        session_id=agent.get("agent_session", {}).get("value") or session,
    )
    if not session:
        herdr.prompt(name, "Start up.")
    effort.log("launched", pane_id=pane_id, resumed=bool(session))
    out(f"{name} running in {pane_id}; open it from the Claude app under Remote Control as {name}")


def cmd_efforts(args):
    out(Effort.all())


def cmd_status(args):
    effort = Effort.current(args.effort)
    live = {a["pane_id"]: a for a in herdr.agents()}
    rows = []
    for name, e in effort.roster.items():
        agent = live.get(e.get("pane_id"), {})
        rows.append({"name": name, "status": agent.get("agent_status", "gone"), **e})
    out({"settings": effort.settings, "roster": rows, "confidence": effort.confidence()})


def cmd_discover(args):
    effort = Effort.current(args.effort)
    mine = {e.get("pane_id") for e in effort.roster.values()} | {effort.settings.get("coordinator_pane")}
    out([
        {k: a.get(k) for k in ("name", "pane_id", "agent", "agent_status", "cwd", "terminal_title_stripped")}
        for a in herdr.agents()
        if a["pane_id"] not in mine
    ])


def git_root(path: str) -> str:
    return subprocess.run(
        ["git", "-C", path, "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True
    ).stdout.strip()


def cmd_attach(args):
    effort = Effort.current(args.effort)
    agent = next((a for a in herdr.agents() if args.target in (a["pane_id"], a.get("name"))), None)
    if not agent:
        raise SystemExit(f"no live agent {args.target}")
    repo = git_root(agent["cwd"])
    name = args.name or agent_name(effort.slug, Path(repo).name, *([args.role] if args.role != "dev" else []))
    herdr.rename_agent(agent["pane_id"], name)
    effort.enlist(name, pane_id=agent["pane_id"], repo=repo, cwd=agent["cwd"], mode="attached", role=args.role, kind=agent["agent"], brief=args.brief)
    out(f"attached {agent['pane_id']} as {name}")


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
    herdr.start_agent(name, pane_id, args.kind, effort.settings.get("agent_args", ["--permission-mode", "auto"]))
    effort.enlist(name, pane_id=pane_id, repo=repo, cwd=cwd, mode=mode, role=args.role, kind=args.kind, brief=args.brief, lead=args.for_agent)
    out(f"spawned {name} in {pane_id} at {cwd}")


def cmd_tell(args):
    effort = Effort.current(args.effort)
    text = " ".join(args.text)
    herdr.prompt(args.agent, text)
    effort.log("told", agent=args.agent, text=text)
    out(f"sent to {args.agent}")


def cmd_read(args):
    out(herdr.read(args.agent, args.lines))


def cmd_keys(args):
    effort = Effort.current(args.effort)
    herdr.send_keys(args.agent, args.keys)
    effort.log("keys", agent=args.agent, keys=args.keys)


def cmd_release(args):
    Effort.current(args.effort).discharge(args.agent)
    out(f"released {args.agent} from the roster; its pane is untouched")


def cmd_watch(args):
    watch.run(Effort.current(args.effort), args.interval)


def cmd_gate(args):
    effort = Effort.current(args.effort)
    out(gate.decide(effort, args.agent, args.request, args.draft, args.category))


def cmd_precedent(args):
    effort = Effort.current(args.effort)
    effort.add_precedent(args.category, args.request, args.draft, args.answer, args.agreed)
    out(effort.confidence().get(args.category))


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

    s = add("launch", cmd_launch, "start or resume an effort's coordinator session")
    s.add_argument("slug")

    add("efforts", cmd_efforts, "list efforts")
    add("status", cmd_status, "roster with live states and confidence")
    add("discover", cmd_discover, "live herdr agents not on the roster")

    s = add("attach", cmd_attach, "put an existing herdr agent on the roster")
    s.add_argument("target", help="pane id or agent name")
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

    s = add("tell", cmd_tell, "send a prompt to an agent")
    s.add_argument("agent")
    s.add_argument("text", nargs="+")

    s = add("read", cmd_read, "read an agent's recent output")
    s.add_argument("agent")
    s.add_argument("--lines", type=int, default=80)

    s = add("keys", cmd_keys, "send keys to an agent's UI, e.g. a permission dialog")
    s.add_argument("agent")
    s.add_argument("keys", nargs="+")

    s = add("release", cmd_release, "take an agent off the roster")
    s.add_argument("agent")

    s = add("watch", cmd_watch, "print a line whenever a roster agent needs attention")
    s.add_argument("--interval", type=float, default=3)

    s = add("gate", cmd_gate, "ask Jev whether a draft reply may go out without Sean")
    s.add_argument("--agent", required=True)
    s.add_argument("--request", required=True)
    s.add_argument("--draft", required=True)
    s.add_argument("--category")

    s = add("precedent", cmd_precedent, "record how Sean answered an escalation")
    s.add_argument("--category", required=True)
    s.add_argument("--request", required=True)
    s.add_argument("--draft", required=True)
    s.add_argument("--answer", required=True)
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--agreed", dest="agreed", action="store_true")
    g.add_argument("--overridden", dest="agreed", action="store_false")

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
    args.fn(args)
