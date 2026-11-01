"""The one judge of whether a worker's branch is fit to land (DESIGN.md, Landing: one judge of fit to land).

`check` holds every rule, the role rules included, so no rule lives in the CLI or in two places: `ready` (the worker's
ready_check) and `fit` (Landing's first phase) both call it and differ only in which of its findings refuse. A Landing rebases a
branch main moved past, so being behind main, or having nothing past it, refuses only the ready check.
"""
from pathlib import Path

from coordinator import agents, harness, system

# Operations git can leave half done in a worktree, by the file it keeps while one is under way.
UNFINISHED = {"rebase-merge": "rebase", "rebase-apply": "rebase", "MERGE_HEAD": "merge", "CHERRY_PICK_HEAD": "cherry-pick",
              "REVERT_HEAD": "revert"}
UNSAVED_SHOWN = 20


def check(worktree: str | Path, role: str | None = None, root: Path | None = None) -> dict:
    """A worker's branch as it stands against local main: branch, head, main, base (main's head), commits past main, and its
    findings, each with its fix: `problems` refuse both the ready check and a Landing, `stale` only the ready check."""
    root = root or system.ROOT
    git = system.git
    problems = []
    if git(worktree, "rev-parse", "--git-dir") == git(worktree, "rev-parse", "--git-common-dir"):
        problems.append("it is not a linked worktree; a worker builds in a worktree of its own")
    under_way = {op for marker, op in UNFINISHED.items() if (Path(worktree) / git(worktree, "rev-parse", "--git-path", marker)).exists()}
    problems += [f"it is mid-{op}; finish it (git {op} --continue) or drop it (git {op} --abort)" for op in sorted(under_way)]
    branch = git(worktree, "branch", "--show-current")
    if not branch:
        problems.append("it is on a detached head, not its branch; check out its branch with the commits on it")
    if files := agents.unsaved(str(worktree)):
        more = f" and {len(files) - UNSAVED_SHOWN} more" if len(files) > UNSAVED_SHOWN else ""
        problems.append(f"uncommitted files: {', '.join(files[:UNSAVED_SHOWN])}{more}; commit them or drop them")
    main = git(root, "branch", "--show-current")
    if role == "harness":
        # Bash can write anywhere, so the Guard is not the last word: a Harness Agent's branch lands only if it stayed in its paths.
        if strays := harness.outside(git(worktree, "diff", "--name-only", f"{main}...HEAD").splitlines()):
            problems.append(f"it changed paths a Harness Agent may not: {', '.join(strays)}; send it back")
    base, head = git(root, "rev-parse", main), git(worktree, "rev-parse", "HEAD")
    commits = git(worktree, "log", "--oneline", f"{main}..HEAD").splitlines()
    stale = []
    if not system.ancestor(root, base, head):
        stale.append(f"it is not on top of local {main} ({base[:12]}); rebase onto {main}")
    if not commits:
        stale.append(f"it has no commits of its own past {main}")
    return {"worktree": str(worktree), "branch": branch, "head": head, "main": main, "base": base, "commits": commits,
            "problems": problems, "stale": stale}


def ready(worktree: str | Path, role: str | None = None, root: Path | None = None) -> dict:
    """A worker's own check before it reports ready to land: refused (LandError, kind worker) naming every finding, else its
    branch, head, and commits, with the lines to paste into the report."""
    c = check(worktree, role, root)
    if found := c["problems"] + c["stale"]:
        raise system.LandError(f"{worktree} is not ready to land: {'; '.join(found)}", "worker")
    report = "\n".join([f"Branch {c['branch']}, head {c['head']}, on {c['main']} {c['base'][:12]}, worktree clean.", "Commits:",
                        *(f"- {line}" for line in c["commits"])])
    return {"ready": True, "branch": c["branch"], "head": c["head"], "base": c["main"], "base_head": c["base"], "commits": c["commits"],
            "report": report}


def fit(worktree: str | Path, role: str | None = None, root: Path | None = None) -> dict:
    """Landing's first phase: the candidate, refused (LandError, kind worker) when anything but being behind main is wrong."""
    c = check(worktree, role, root)
    if c["problems"]:
        raise system.LandError(f"{worktree} is not ready to land: {'; '.join(c['problems'])}; the worker runs ready_check before it reports ready",
                               "worker")
    return c
