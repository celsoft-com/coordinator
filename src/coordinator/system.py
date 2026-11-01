import json
import os
import re
import subprocess
from pathlib import Path

from coordinator import agents, architect, decisions, herdr, messages, runs
from coordinator.effort import ROOT, Effort, agent_name


# Whose a refused Landing is: the worker's branch or worktree (it must change them, so its ready mark is lifted), main held by
# another change, the live system or anything outside the branch, or a reply lost on the way back (the land may have run on).
KINDS = ("worker", "busy", "system", "unknown")


class LandError(RuntimeError):
    """A refused Landing and its kind, one of KINDS. Its text starts with the kind in brackets, so the kind crosses every hop that
    carries only text (the committer's process, the bus reply, the CLI's exit, a run message) unchanged; `of` reads it back."""

    def __init__(self, why: str, kind: str = "system"):
        assert kind in KINDS, kind
        self.why, self.kind = why, kind
        super().__init__(f"[{kind}] {why}")

    @classmethod
    def of(cls, text: str, kind: str = "system") -> "LandError":
        """The refusal a text carries: its own kind when it names one, else kind."""
        if m := re.match(rf"\[({'|'.join(KINDS)})\] (.*)", text, re.S):
            return cls(m[2], m[1])
        return cls(text, kind)


# The committer's child runs with PYTHONPATH on the main checkout's src (committer.in_child), so a branch's tests run without
# it, and without a virtualenv from elsewhere, to import the branch's own code.
NOT_INHERITED = ("PYTHONPATH", "VIRTUAL_ENV")


def own_code_env() -> dict:
    return {k: v for k, v in os.environ.items() if k not in NOT_INHERITED}


def git(cwd: str | Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise LandError(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def land(worktree: str, since: str | None = None, head: str | None = None) -> dict:
    """Land a worker's branch on main through the one committer (committer.py), which holds main from the first check through the
    push, so nothing moves it meanwhile. head is the branch head the Maintainer approved: the land is refused when the branch has
    moved from it, so nothing lands unreviewed."""
    from coordinator import bus, committer
    try:
        return committer.change("land", worktree=worktree, since=since, head=head)
    except bus.Refused as e:
        raise LandError.of(str(e)) from None
    except bus.Unanswered as e:
        raise LandError(f"the Landing's reply was lost ({e}); it may have run on, so check main and the worker's branch before landing again",
                        "unknown") from None


def approved(root: Path, worktree: str, branch: str, head: str) -> None:
    """Refuse a branch whose head is not the one approved, naming what differs."""
    proc = subprocess.run(["git", "-C", worktree, "rev-parse", "--verify", "--quiet", f"{head}^{{commit}}"], capture_output=True, text=True)
    if proc.returncode != 0:
        raise LandError(f"head {head} is not a commit in {branch}'s repo; pass the head the ready-to-land names", "worker")
    want, have = proc.stdout.strip(), git(worktree, "rev-parse", "HEAD")
    if want == have:
        return
    if ancestor(root, want, have):
        extra = git(worktree, "log", "--oneline", f"{want}..{have}").splitlines()
        raise LandError(f"{branch} has {len(extra)} commit(s) past the approved head {head[:12]}: {'; '.join(extra)}; "
                        f"the Maintainer reviews them and names the new head ({have[:12]}) before it lands", "worker")
    raise LandError(f"{branch}'s head is {have[:12]}, not the approved {head[:12]}, which is not on the branch (rebased or reset since); "
                    f"the Maintainer reviews it again and names the new head", "worker")


# Operations git can leave half done in a worktree, by the file it keeps while one is under way.
UNFINISHED = {"rebase-merge": "rebase", "rebase-apply": "rebase", "MERGE_HEAD": "merge", "CHERRY_PICK_HEAD": "cherry-pick",
              "REVERT_HEAD": "revert"}
UNSAVED_SHOWN = 20


def unclean(worktree: str | Path) -> list[str]:
    """Why a worktree cannot land as it stands, each with its fix: an operation git left half done, a detached head, uncommitted files."""
    under_way = {op for marker, op in UNFINISHED.items() if (Path(worktree) / git(worktree, "rev-parse", "--git-path", marker)).exists()}
    problems = [f"it is mid-{op}; finish it (git {op} --continue) or drop it (git {op} --abort)" for op in sorted(under_way)]
    if not git(worktree, "branch", "--show-current"):
        problems.append("it is on a detached head, not its branch; check out its branch with the commits on it")
    if files := agents.unsaved(str(worktree)):
        more = f" and {len(files) - UNSAVED_SHOWN} more" if len(files) > UNSAVED_SHOWN else ""
        problems.append(f"uncommitted files: {', '.join(files[:UNSAVED_SHOWN])}{more}; commit them or drop them")
    return problems


def ready(worktree: str | Path) -> dict:
    """A worker's own check before it reports ready to land: refused unless its worktree is clean, on its branch, not mid-rebase, with
    commits of its own, and on top of local main; otherwise its branch, head, and commits, with the lines to paste into the report."""
    problems = unclean(worktree)
    main = git(ROOT, "branch", "--show-current")
    base, head = git(ROOT, "rev-parse", main), git(worktree, "rev-parse", "HEAD")
    if not ancestor(ROOT, base, head):
        problems.append(f"it is not on top of local {main} ({base[:12]}); rebase onto {main}")
    commits = git(worktree, "log", "--oneline", f"{main}..HEAD").splitlines()
    if not commits:
        problems.append(f"it has no commits of its own past {main}")
    if problems:
        raise LandError(f"{worktree} is not ready to land: {'; '.join(problems)}", "worker")
    branch = git(worktree, "branch", "--show-current")
    report = "\n".join([f"Branch {branch}, head {head}, on {main} {base[:12]}, worktree clean.", "Commits:", *(f"- {c}" for c in commits)])
    return {"ready": True, "branch": branch, "head": head, "base": main, "base_head": base, "commits": commits, "report": report}


def landing(root: Path, worktree: str, since: str | None = None, head: str | None = None) -> dict:
    """The Landing itself, run only by the committer while it holds main: checks, rebase, tests, fast-forward, install, push."""
    branch = git(worktree, "branch", "--show-current")
    runs.step("checking the worktree and the live checkout")
    if git(worktree, "rev-parse", "--git-dir") == git(worktree, "rev-parse", "--git-common-dir"):
        raise LandError(f"{worktree} is not a linked worktree", "worker")
    if problems := unclean(worktree):
        raise LandError(f"{worktree} is not ready to land: {'; '.join(problems)}; the worker runs ready_check before it reports ready", "worker")
    if files := git(root, "diff", "--name-only", "HEAD").splitlines():
        if files == [architect.DESIGN]:
            raise LandError(f"the Architect has unsaved {architect.DESIGN} edits; it saves them with `mcp__bus__architect_save`, then land again", "system")
        raise LandError(f"live checkout has uncommitted changes: {', '.join(files)}", "system")
    main = git(root, "branch", "--show-current")
    before = git(root, "rev-parse", "HEAD")
    if since and not ancestor(root, since, before):
        raise LandError(f"{since} is not on {main}", "system")
    if head:
        approved(root, worktree, branch, head)
    old = git(worktree, "rev-parse", "HEAD")
    # One shape however the branch stood, so the caller always matches what landed to the approved list by `commits` (old to new).
    # A branch already on main (a landing that crashed after its fast-forward, or work landed another way) has nothing left to test or merge.
    moved = {"rebased": False, "why": f"{branch} was already on {main}", "approved": head or old, "landed_head": old, "onto": before,
             "commits": rehashed(worktree, since or before, old, since or before, old)}
    if not ancestor(root, branch, before):
        moved.update(why=f"{branch} was already on top of {main}", commits=rehashed(worktree, before, old, before, old))
        if not ancestor(root, before, branch):
            fork = git(worktree, "merge-base", old, before)
            runs.step(f"rebasing {branch} onto {main}")
            rebase(worktree, main)
            clear_leftovers(worktree, old, "HEAD")
            new = git(worktree, "rev-parse", "HEAD")
            # The rebase gives every commit a new hash.
            moved.update(rebased=True, why=f"{main} had moved past {branch}'s base {fork[:12]}", landed_head=new,
                         commits=rehashed(worktree, fork, old, before, new))
        subprocess.run(["mise", "trust", "-q"], cwd=worktree, capture_output=True)
        tested = git(worktree, "rev-parse", "HEAD")
        runs.step(f"running the tests in {worktree}")
        tests = subprocess.run(["mise", "run", "test"], cwd=worktree, capture_output=True, text=True, env=own_code_env())
        if tests.returncode != 0:
            raise LandError("tests failed:\n" + "\n".join((tests.stdout + tests.stderr).splitlines()[-15:]), "worker")
        # Only the commit the tests ran on lands: one the worker added meanwhile was neither tested nor approved.
        if (now := git(worktree, "rev-parse", "HEAD")) != tested:
            raise LandError(f"{branch} moved from {tested[:12]} to {now[:12]} while its tests ran; the Maintainer reviews it and names the new head", "worker")
        runs.step(f"fast-forwarding {main}")
        git(root, "merge", "--ff-only", "-q", tested)
    base = git(root, "rev-parse", since) if since else before
    commits, changed = git(root, "log", "--oneline", f"{base}..HEAD").splitlines(), git(root, "diff", "--name-only", f"{base}..HEAD").splitlines()
    deleted = git(root, "diff", "--name-only", "--diff-filter=D", f"{base}..HEAD").splitlines()
    runs.step("running the Install Manifest")
    install = run_install(root)
    runs.step(f"pushing {main}")
    return {"landed": branch, "into": main, "from": base, "commits": commits, "rebase": moved, "changed": changed, "deleted": deleted,
            "install": install,
            **push(root, main)}


def rebase(worktree: str, onto: str) -> None:
    # The Architect commits DESIGN.md on main at any time, so a worker's branch is often one commit behind when it lands.
    proc = subprocess.run(["git", "-C", worktree, "rebase", "-q", onto], capture_output=True, text=True)
    if proc.returncode == 0:
        return
    conflicts = subprocess.run(["git", "-C", worktree, "diff", "--name-only", "--diff-filter=U"], capture_output=True, text=True).stdout.split()
    subprocess.run(["git", "-C", worktree, "rebase", "--abort"], capture_output=True)
    if conflicts:
        raise LandError(f"rebasing onto {onto} conflicts in {', '.join(conflicts)}; have the Maintainer rebase and resolve them", "worker")
    raise LandError(f"rebasing onto {onto} failed: {(proc.stderr or proc.stdout).strip()[-300:]}", "worker")


def rehashed(checkout: str | Path, old_base: str, old: str, new_base: str, new: str) -> list[dict]:
    """Each commit of old_base..old with its hash after the rebase to new_base..new, oldest first, paired by patch id, else by subject
    (a change whose context main moved); new is None for a commit the rebase dropped as already on main."""
    olds, news = commits_of(checkout, old_base, old), commits_of(checkout, new_base, new)
    left, pairs = list(news), {}
    for key in ("patch", "subject"):
        for c in olds:
            if c["sha"] not in pairs and c[key] and (match := next((n for n in left if n[key] == c[key]), None)):
                pairs[c["sha"]] = match["sha"]
                left.remove(match)
    return [{"old": c["sha"], "new": pairs.get(c["sha"]), "subject": c["subject"]} for c in olds]


def commits_of(checkout: str | Path, base: str, tip: str) -> list[dict]:
    listed = [line.split("\0", 1) for line in git(checkout, "log", "--reverse", "--format=%H%x00%s", f"{base}..{tip}").splitlines()]
    patch = subprocess.run(["git", "-C", str(checkout), "patch-id", "--stable"], capture_output=True, text=True,
                           input=git(checkout, "log", "-p", "--format=commit %H", f"{base}..{tip}")).stdout
    patches = {sha: pid for pid, sha in (line.split() for line in patch.splitlines())}
    return [{"sha": sha, "subject": subject, "patch": patches.get(sha)} for sha, subject in listed]


def clear_leftovers(checkout: str | Path, old: str, new: str) -> None:
    """Remove ignored leftovers (__pycache__ and the like) of every directory old..new deleted outright, so the tests read the disk
    as the commit has it; a directory that still holds a tracked file is never touched."""
    gone = git(checkout, "diff", "--name-only", "--no-renames", "--diff-filter=D", old, new).splitlines()
    tracked = {str(parent) for name in git(checkout, "ls-tree", "-r", "--name-only", new).splitlines() for parent in Path(name).parents}
    dirs = set()
    for name in gone:
        dead = [str(parent) for parent in Path(name).parents if str(parent) not in tracked]
        if dead:
            dirs.add(dead[-1])
    if dirs:
        git(checkout, "clean", "-fdXq", "--", *sorted(dirs))


def ancestor(root: Path, older: str, newer: str) -> bool:
    return subprocess.run(["git", "-C", str(root), "merge-base", "--is-ancestor", older, newer], capture_output=True).returncode == 0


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


HOOKS = ROOT / "tmp" / "hooks"


def overwatch_pane(snap: dict, hooks: Path | None = None) -> str | None:
    hooks = hooks or HOOKS
    roles = sorted(hooks.glob("*.role"), key=lambda p: p.stat().st_mtime, reverse=True) if hooks.is_dir() else []
    sessions = [p.stem for p in roles if p.read_text().strip() == "overwatch"]
    by_session = {a.get("agent_session", {}).get("value"): a["pane_id"] for a in snap["agents"]}
    if pane := next((by_session[s] for s in sessions if s in by_session), None):
        return pane
    tabs = {t["tab_id"] for t in snap["tabs"] if t.get("label", "").split(" · ")[0] == "overwatch"}
    return next((a["pane_id"] for a in snap["agents"] if a.get("tab_id") in tabs), None)


# Sean reads the coordinator's chat in the app, so anything typed into it that is not for him says so first.
FROM_OVERWATCH = "OW>COORD: "


def to_coordinator(slug: str, text: str, sean: bool = False) -> dict | str:
    settings = Effort(slug).settings
    pane = settings.get("coordinator_pane")
    if not pane:
        return "never launched"
    if settings.get("stopped"):
        return f"stopped on request; not delivered until `coord launch {slug}`"
    try:
        return messages.send(agent_name("coord", slug), text, sean)
    except SystemExit as e:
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
    return to_coordinator(slug, sean=True, text=f"WEB>COORD: {pid}: {text}\nAct on it and `resolve {pid}`, or reply on the page with `note {pid} <message>`.")


def answer_page(page: Effort, pid: str, text: str) -> dict | str:
    # Sean's answer on the Harness or Architect page goes straight to that page's running agent, not through the Overwatcher.
    kind = page.settings["kind"]
    who, prefix = {"harness": ("Harness Agent", "WEB>HARNESS"), "architect": ("Architect", "WEB>ARCHITECT")}[kind]
    running = sorted((n for n, m in page.roster.items() if herdr.agent_by_pane(m.get("pane_id"))), key=lambda n: n != kind)
    if not running:
        return f"no {who} running; it will see the answer on the {kind.title()} page when one starts"
    try:
        return messages.send(running[0], sean=True, text=f"{prefix}: {pid}: {text}\nAct on it and call `mcp__bus__resolve` with id {pid}, or reply on the page with `mcp__bus__note`.")
    except SystemExit as e:
        return f"not delivered: {e}"


def received(result: dict | str) -> str:
    return messages.received(result)


def tell_coordinator(slug: str, text: str) -> dict | str:
    return to_coordinator(slug, FROM_OVERWATCH + text)


def broadcast(text: str) -> dict[str, dict | str]:
    return {slug: tell_coordinator(slug, text) for slug in Effort.all()}
