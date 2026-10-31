import json
import re
import subprocess
from pathlib import Path

from coordinator import agents, decisions, harness, herdr
from coordinator.effort import ROOT, Effort


class LandError(RuntimeError):
    pass


def git(cwd: str | Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise LandError(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def reload_hints(changed: list[str]) -> list[str]:
    hints = []
    skills = sorted({Path(f).parts[2] for f in changed if f.startswith(".claude/skills/")})
    if skills:
        hints.append(f"re-read skills: {', '.join(skills)}")
    if any(f.startswith("src/") for f in changed):
        hints.append("restart Watchers (scripts changed)")
    if any(f.startswith((".claude/hooks/", ".claude/settings")) for f in changed):
        hints.append("hooks already live")
    return hints


def rollout(changed: list[str], commits: list[str]) -> str | None:
    skills = sorted({"/".join(Path(f).parts[:3]) + "/SKILL.md" for f in changed if f.startswith(".claude/skills/")})
    claude_md = sorted(f for f in changed if Path(f).name == "CLAUDE.md")
    scripts = any(f.startswith("src/") for f in changed)
    hooks = any(f.startswith((".claude/hooks/", ".claude/settings")) for f in changed)
    archetypes = any(f.startswith("archetypes/") for f in changed)
    kinds = [k for k, hit in [("skills", skills), ("scripts", scripts), ("hooks", hooks), ("CLAUDE.md", claude_md), ("archetypes", archetypes)] if hit]
    if not kinds:
        return None
    lines = [f"System update landed: {'; '.join(c.split(' ', 1)[-1] for c in commits)}.", f"Changed: {', '.join(kinds)}."]
    if skills or claude_md:
        lines.append(f"Re-read now: {', '.join(skills + claude_md)}.")
    if scripts:
        lines.append("Restart your Watcher now (scripts changed).")
    if hooks:
        lines.append("Hooks and settings are already live.")
    if archetypes:
        lines.append("Archetype changes apply to new Efforts.")
    lines.append("Act on the new rules from here on.")
    return " ".join(lines)


def land(worktree: str) -> dict:
    if git(worktree, "rev-parse", "--git-dir") == git(worktree, "rev-parse", "--git-common-dir"):
        raise LandError(f"{worktree} is not a linked worktree")
    if git(worktree, "status", "--porcelain"):
        raise LandError("worktree has uncommitted changes; have the Maintainer commit first")
    if git(ROOT, "status", "--porcelain", "--untracked-files=no"):
        raise LandError("live checkout has uncommitted changes")
    main = git(ROOT, "branch", "--show-current")
    branch = git(worktree, "branch", "--show-current")
    subprocess.run(["mise", "trust", "-q"], cwd=worktree, capture_output=True)
    tests = subprocess.run(["mise", "run", "test"], cwd=worktree, capture_output=True, text=True)
    if tests.returncode != 0:
        raise LandError("tests failed:\n" + "\n".join((tests.stdout + tests.stderr).splitlines()[-15:]))
    before = git(ROOT, "rev-parse", "HEAD")
    if subprocess.run(["git", "-C", str(ROOT), "merge-base", "--is-ancestor", before, branch]).returncode != 0:
        raise LandError(f"{branch} does not fast-forward {main}; have the Maintainer rebase onto {main}")
    git(ROOT, "merge", "--ff-only", "-q", branch)
    changed = git(ROOT, "diff", "--name-only", f"{before}..HEAD").splitlines()
    return {"landed": branch, "into": main, "from": before, "commits": git(ROOT, "log", "--oneline", f"{before}..HEAD").splitlines(), "changed": changed,
            "reload": reload_hints(changed), "install": run_install(ROOT), **push(ROOT, main)}


def run_install(root: Path) -> dict:
    # A fresh process from the main checkout, so the install code a Landing brings is the code that runs, not what this process imported.
    proc = subprocess.run(["mise", "run", "-q", "coord", "--", "install"], cwd=root, capture_output=True, text=True)
    lines = proc.stdout.strip().splitlines()
    if proc.returncode == 0 and lines:
        try:
            return json.loads(lines[-1])
        except ValueError:
            pass
    return {"errors": [f"coord install exited {proc.returncode}: " + "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-5:])]}


PIECE = re.compile(r"Plan ([a-z0-9-]+), piece (p\d+)")


def landed_pieces(root: Path, since: str) -> list[tuple[str, str, str]]:
    # Which Plan pieces a landing delivered, from the "Plan <slug>, piece <id>" line Maintainer commits carry.
    found = []
    for entry in git(root, "log", "--format=%h%x00%B%x1e", f"{since}..HEAD").split("\x1e"):
        sha, _, body = entry.strip().partition("\x00")
        found += [(slug, piece, sha) for slug, piece in PIECE.findall(body)]
    return found


def push(root: Path, branch: str) -> dict:
    # Sean's standing order for this repo: every landing goes straight to GitHub, so the record is never behind.
    proc = subprocess.run(["git", "-C", str(root), "push", "-q", "origin", branch], capture_output=True, text=True)
    if proc.returncode != 0:
        return {"push_failed": (proc.stderr or proc.stdout).strip()[-300:]}
    return {"pushed": git(root, "rev-parse", "--short", f"origin/{branch}")}


def overwatch_pane(snap: dict, hooks: Path = ROOT / "tmp" / "hooks") -> str | None:
    roles = sorted(hooks.glob("*.role"), key=lambda p: p.stat().st_mtime, reverse=True) if hooks.is_dir() else []
    sessions = [p.stem for p in roles if p.read_text().strip() == "overwatch"]
    by_session = {a.get("agent_session", {}).get("value"): a["pane_id"] for a in snap["agents"]}
    if pane := next((by_session[s] for s in sessions if s in by_session), None):
        return pane
    tabs = {t["tab_id"] for t in snap["tabs"] if t.get("label", "").split(" · ")[0] == "overwatch"}
    return next((a["pane_id"] for a in snap["agents"] if a["tab_id"] in tabs), None)


PLANNER_FILES = ("roles/planner.md", "CLAUDE.md", "GLOSSARY.md")


def planner_rollout(changed: list[str], commits: list[str]) -> str | None:
    reread = [f for f in PLANNER_FILES if f in changed]
    hooks = any(f.startswith((".claude/hooks/", ".claude/settings")) for f in changed)
    if not reread and not hooks:
        return None
    lines = [f"System update landed: {'; '.join(c.split(' ', 1)[-1] for c in commits)}."]
    if reread:
        lines.append(f"Re-read now: {', '.join(reread)}.")
    if hooks:
        lines.append("Hooks and the Guard are already live.")
    lines.append("Follow the new rules from here on, in this Plan too.")
    return " ".join(lines)


# Sean reads the coordinator's chat in the app, so anything typed into it that is not for him says so first.
FROM_OVERWATCH = "OW>COORD: "


def to_coordinator(slug: str, text: str) -> dict | str:
    settings = Effort(slug).settings
    pane = settings.get("coordinator_pane")
    if not pane:
        return "never launched"
    if settings.get("stopped"):
        return f"stopped on request; not delivered until `coord launch {slug}`"
    try:
        return agents.send(pane, text)
    except (agents.AgentError, herdr.HerdrError) as e:
        return f"not delivered: {e}"


def answer_decision(slug: str, pid: str, text: str) -> dict | str:
    # A coordinator that also asked in its chat sits in that dialog until it is answered, so answer it there rather than queue text behind it.
    effort = Effort(slug)
    pane = effort.settings.get("coordinator_pane")
    if effort.settings.get("stopped"):
        return to_coordinator(slug, "")
    try:
        d = pane and agents.current_dialog(pane)
        if d and d["kind"] == "question" and decisions.matching(effort.pending, d["question"], [o["label"] for o in d["options"]]) == pid:
            return agents.choose(pane, text)
    except (agents.AgentError, herdr.HerdrError) as e:
        return f"not delivered: {e}"
    return to_coordinator(slug, f"WEB>COORD: {pid}: {text}\nAct on it and `resolve {pid}`, or reply on the page with `note {pid} <message>`.")


def answer_harness(pid: str, text: str) -> dict | str:
    # Sean's answer goes straight to the Harness Agent that asked, not through the Overwatcher.
    running = [m for m in Effort.harness().roster.values() if herdr.agent_by_pane(m.get("pane_id"))]
    if not running:
        return "no Harness Agent running; it will see the answer on the Harness page when one starts"
    try:
        # The agent works in a worktree, so the commands it is given run from the main checkout, where the Harness page lives.
        c = harness.coord()
        return agents.send(running[0]["pane_id"], f"WEB>HARNESS: {pid}: {text}\nAct on it and `{c} --harness resolve {pid}`, or reply on the page with `{c} --harness note {pid} <message>`.")
    except (agents.AgentError, herdr.HerdrError) as e:
        return f"not delivered: {e}"


def received(result: dict | str) -> str:
    if isinstance(result, str):
        return result
    if "queued" in result:
        return "queued"
    return "stuck" if result.get("after", {}).get("stuck") else "yes"


def tell_coordinator(slug: str, text: str) -> dict | str:
    return to_coordinator(slug, FROM_OVERWATCH + text)


def broadcast(text: str) -> dict[str, dict | str]:
    return {slug: tell_coordinator(slug, text) for slug in Effort.all()}
