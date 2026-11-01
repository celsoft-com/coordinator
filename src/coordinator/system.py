import json
import re
from pathlib import Path

from coordinator import agents, checkout, decisions, herdr, messages, recordmerge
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


def git(cwd: str | Path, *args: str) -> str:
    proc = checkout.run(cwd, ["git", *args])
    if proc.returncode != 0:
        raise LandError(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def approved(root: Path, worktree: str, branch: str, head: str) -> None:
    """Refuse a branch whose head is not the one approved, naming what differs."""
    proc = checkout.run(worktree, ["git", "rev-parse", "--verify", "--quiet", f"{head}^{{commit}}"])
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


def rebase(worktree: str, onto: str) -> None:
    # The Architect commits DESIGN.md on main at any time, so a worker's branch is often one commit behind when it lands; two pieces
    # that each add a Failure Record entry merge with both kept (recordmerge).
    proc = checkout.run(worktree, ["git", *recordmerge.GIT_CONFIG, "rebase", "-q", onto])
    if proc.returncode == 0:
        return
    conflicts = checkout.run(worktree, ["git", "diff", "--name-only", "--diff-filter=U"]).stdout.split()
    checkout.run(worktree, ["git", "rebase", "--abort"])
    if conflicts:
        raise LandError(f"rebasing onto {onto} conflicts in {', '.join(conflicts)}; have the Maintainer rebase and resolve them", "worker")
    raise LandError(f"rebasing onto {onto} failed: {(proc.stderr or proc.stdout).strip()[-300:]}", "worker")


def rehashed(olds: list[dict], news) -> list[dict]:
    """Each approved commit (sha, subject, patch) with its hash among news after the rebase, oldest first, paired by patch id, else by
    subject (a change whose context main moved); new is None for a commit the rebase dropped as already on main."""
    left, pairs = list(news), {}
    for key in ("patch", "subject"):
        for c in olds:
            if c["sha"] not in pairs and c[key] and (match := next((n for n in left if n[key] == c[key]), None)):
                pairs[c["sha"]] = match["sha"]
                left.remove(match)
    return [{"old": c["sha"], "new": pairs.get(c["sha"]), "subject": c["subject"]} for c in olds]


def commits_of(where: str | Path, base: str, tip: str) -> list[dict]:
    listed = [line.split("\0", 1) for line in git(where, "log", "--reverse", "--format=%H%x00%s", f"{base}..{tip}").splitlines()]
    patch = checkout.run(where, ["git", "patch-id", "--stable"],
                         input=git(where, "log", "-p", "--format=commit %H", f"{base}..{tip}")).stdout
    patches = {sha: pid for pid, sha in (line.split() for line in patch.splitlines())}
    return [{"sha": sha, "subject": subject, "patch": patches.get(sha)} for sha, subject in listed]


def clear_leftovers(where: str | Path, old: str, new: str) -> None:
    """Remove ignored leftovers (__pycache__ and the like) of every directory old..new deleted outright, so the tests read the disk
    as the commit has it; a directory that still holds a tracked file is never touched."""
    gone = git(where, "diff", "--name-only", "--no-renames", "--diff-filter=D", old, new).splitlines()
    tracked = {str(parent) for name in git(where, "ls-tree", "-r", "--name-only", new).splitlines() for parent in Path(name).parents}
    dirs = set()
    for name in gone:
        dead = [str(parent) for parent in Path(name).parents if str(parent) not in tracked]
        if dead:
            dirs.add(dead[-1])
    if dirs:
        git(where, "clean", "-fdXq", "--", *sorted(dirs))


def ancestor(root: Path, older: str, newer: str) -> bool:
    return checkout.run(root, ["git", "merge-base", "--is-ancestor", older, newer]).returncode == 0


def run_install(root: Path) -> dict:
    # A fresh process from the main checkout, so the install code a Landing brings is the code that runs, not what this process imported.
    proc = checkout.run(root, ["mise", "run", "-q", "coord", "--", "install"])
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
    proc = checkout.run(root, ["git", "push", "-q", "origin", branch])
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
