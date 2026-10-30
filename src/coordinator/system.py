import subprocess
from pathlib import Path

from coordinator import agents, herdr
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
        hints.append("restart watchers (scripts changed)")
    if any(f.startswith((".claude/hooks/", ".claude/settings")) for f in changed):
        hints.append("hooks already live")
    return hints


def land(worktree: str) -> dict:
    if git(worktree, "rev-parse", "--git-dir") == git(worktree, "rev-parse", "--git-common-dir"):
        raise LandError(f"{worktree} is not a linked worktree")
    if git(worktree, "status", "--porcelain"):
        raise LandError("worktree has uncommitted changes; have the maintainer commit first")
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
        raise LandError(f"{branch} does not fast-forward {main}; have the maintainer rebase onto {main}")
    git(ROOT, "merge", "--ff-only", "-q", branch)
    changed = git(ROOT, "diff", "--name-only", f"{before}..HEAD").splitlines()
    return {"landed": branch, "into": main, "commits": git(ROOT, "log", "--oneline", f"{before}..HEAD").splitlines(), "changed": changed, "reload": reload_hints(changed)}


def overwatch_pane(snap: dict, hooks: Path = ROOT / "tmp" / "hooks") -> str | None:
    roles = sorted(hooks.glob("*.role"), key=lambda p: p.stat().st_mtime, reverse=True) if hooks.is_dir() else []
    sessions = [p.stem for p in roles if p.read_text().strip() == "overwatch"]
    by_session = {a.get("agent_session", {}).get("value"): a["pane_id"] for a in snap["agents"]}
    if pane := next((by_session[s] for s in sessions if s in by_session), None):
        return pane
    tabs = {t["tab_id"] for t in snap["tabs"] if t.get("label", "").split(" · ")[0] == "overwatch"}
    return next((a["pane_id"] for a in snap["agents"] if a["tab_id"] in tabs), None)


def broadcast(text: str) -> dict[str, dict | str]:
    results = {}
    for slug in Effort.all():
        pane = Effort(slug).settings.get("coordinator_pane")
        try:
            results[slug] = agents.deliver(pane, text) if pane else "never launched"
        except (agents.AgentError, herdr.HerdrError) as e:
            results[slug] = f"not delivered: {e}"
    return results
