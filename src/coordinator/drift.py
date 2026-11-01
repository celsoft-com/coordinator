"""Audit and reset, run only when asked: put back what the Install Manifest placed, and turn every skill or plugin it
did not place, and that is not a committed exception, into a Decision on the Harness page."""

import json
import subprocess
import tomllib
from pathlib import Path

from coordinator import decisions, install
from coordinator.effort import ROOT, Effort

EXCEPTIONS = Path("harness") / "exceptions.toml"
SKILL_DIRS = ("~/.claude/skills", "~/.agents/skills")
PLUGINS = "~/.claude/plugins/installed_plugins.json"
LOCK = "~/.agents/.skill-lock.json"
CHOICES = ["Adopt", "Allow", "Remove"]


def exceptions(root: Path) -> dict:
    return tomllib.loads((root / EXCEPTIONS).read_text())


def scan(root: Path) -> list[dict]:
    """Every skill or plugin on this Mac that the manifest does not install and no exception names."""
    allowed = exceptions(root)
    placed = {str(install.expand(i["destination"])) for i in install.manifest(root) if "destination" in i}
    skills: dict[str, list[str]] = {}
    for folder in SKILL_DIRS:
        base = install.expand(folder)
        for entry in sorted(base.iterdir()) if base.is_dir() else []:
            if entry.name.startswith(".") or str(entry) in placed or entry.name in allowed["skills"]["names"]:
                continue
            skills.setdefault(entry.name, []).append(str(entry))
    found = [{"kind": "skill", "name": name, "paths": paths} for name, paths in sorted(skills.items())]
    plugins = install.expand(PLUGINS)
    installed = json.loads(plugins.read_text()).get("plugins", {}) if plugins.is_file() else {}
    for pid, entries in sorted(installed.items()):
        if pid in allowed["plugins"]["names"] or any(e.get("scope") in allowed["plugins"]["scopes"] for e in entries):
            continue
        found.append({"kind": "plugin", "name": pid, "paths": [e["installPath"] for e in entries if e.get("installPath")],
                      "scopes": sorted({e.get("scope", "") for e in entries})})
    return found


def describe(item: dict) -> str:
    where = ", ".join(item["paths"]) or "no install path"
    return (f"Found {item['kind']} `{item['name']}` at {where}: the Install Manifest does not install it and it is not a committed "
            f"exception. Adopt it into harness/skills, allow it as an exception in {EXCEPTIONS}, or remove it?")


def found_background(item: dict) -> str:
    return (f"The on-request harness check scanned ~/.claude/skills, ~/.agents/skills, and the installed plugins, and found this "
            f"{item['kind']} there although install.toml does not place it and {EXCEPTIONS} does not name it. Adopt makes it the "
            f"repo's own, Allow leaves it installed as a committed exception, Remove deletes it now.")


def check(root: Path = ROOT) -> dict:
    """The on-request run: reset what drifted from the manifest, then ask Sean about everything new. Every step is logged."""
    page = Effort.harness()
    reset = install.run(root=root)
    for name in reset.get("drift", []):
        page.log("drift-reset", item=name)
    for path in reset.get("retired", []):
        page.log("drift-retired", path=path)
    asked, open_already = [], []
    known = {(i["found"]["kind"], i["found"]["name"]) for i in page.pending.values() if i.get("found")}
    for item in scan(root):
        if (item["kind"], item["name"]) in known:
            open_already.append(item["name"])
            continue
        pid = page.add_pending(agent="harness check", repo="coordinator", about=f"{item['kind']} {item['name']}", context=describe(item),
                               choices=CHOICES, thread=[], found=item, background=found_background(item))
        page.log("drift-found", id=pid, kind=item["kind"], name=item["name"], paths=item["paths"])
        asked.append({"id": pid, "kind": item["kind"], "name": item["name"]})
    return {"reset": reset, "decisions": asked, **({"already_open": open_already} if open_already else {})}


def remove(item: dict) -> list[str]:
    """Remove a found skill (its links, copies, and lock entry) or uninstall a found plugin; say what went."""
    if item["kind"] == "plugin":
        proc = plugin_uninstall(item["name"])
        if proc.returncode != 0:
            raise RuntimeError(f"claude plugin uninstall {item['name']}: {(proc.stderr or proc.stdout).strip()}")
        return [f"plugin {item['name']}"]
    gone = [g for path in item["paths"] if (g := install.retire(path, check=False))]
    if lock := install.retire(f"{LOCK}#skills.{item['name']}", check=False):
        gone.append(lock)
    return gone


def plugin_uninstall(pid: str) -> subprocess.CompletedProcess:
    return subprocess.run(["claude", "plugin", "uninstall", pid], capture_output=True, text=True)


def adopt_task(items: list[dict]) -> str:
    return "\n".join(
        f"- Adopt {i['kind']} `{i['name']}` from {', '.join(i['paths'])}: copy it into harness/skills (a plugin's skills, each under its own name), "
        f"add a symlink item for each with replaces for the old copies and any skill-lock entry, and remove nothing else." for i in items)


def allow_task(items: list[dict]) -> str:
    return "\n".join(f"- Allow {i['kind']} `{i['name']}`: add it to {EXCEPTIONS} as a committed exception." for i in items)


def settle(page: Effort | None = None) -> dict:
    """Act on Sean's answers: remove now, and gather adopts and allows for one Harness Agent Task. Free-text answers wait."""
    page = page or Effort.harness()
    removed, adopt, allow, unclear = [], [], [], []
    for pid, text in decisions.answered(page.pending).items():
        item = page.pending[pid].get("found")
        if not item:
            continue
        choice = text.strip().capitalize()
        if choice == "Remove":
            try:
                gone = remove(item)
            except RuntimeError as e:
                page.log("drift-remove-failed", id=pid, name=item["name"], error=str(e))
                unclear.append({"id": pid, "error": str(e)})
                continue
            page.pop_pending(pid, f"removed: {', '.join(gone) or 'nothing was left'}")
            page.log("drift-removed", id=pid, kind=item["kind"], name=item["name"], gone=gone)
            removed.append(item["name"])
        elif choice == "Adopt":
            adopt.append((pid, item))
        elif choice == "Allow":
            allow.append((pid, item))
        else:
            unclear.append({"id": pid, "answer": text})
    lines = [t for t in (adopt_task([i for _, i in adopt]), allow_task([i for _, i in allow])) if t]
    return {"removed": removed, "handoff": [pid for pid, _ in adopt + allow], "task": "\n".join(lines), "unclear": unclear}
