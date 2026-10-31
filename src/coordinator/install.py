import hashlib
import json
import os
import plistlib
import re
import subprocess
import tomllib
from pathlib import Path

from coordinator.effort import ROOT, now

HOME = Path.home()
RECORD = ROOT / "tmp" / "install" / "record.json"
METHODS = ("in-place", "launchagent")
PLACEHOLDER = re.compile(r"{{\s*(\w+)\s*}}")


class InstallError(RuntimeError):
    pass


def run(check: bool = False, root: Path = ROOT) -> dict:
    """Apply the Install Manifest in `root`: place and reload what changed, report drift, uninstall dropped items.

    With `check`, nothing is written or reloaded; the result says what an install would do.
    """
    items = manifest(root)
    record = load_record()
    result = {key: [] for key in ("installed", "changed", "unchanged", "removed", "retired", "drift", "reloaded", "errors")}
    entries, reloads = {}, set()
    for item in items:
        entry, status, drifted = plan(item, record.get(item["name"]), root)
        entries[item["name"]] = entry
        result[status].append(item["name"])
        if drifted:
            result["drift"].append(item["name"])
        if status != "unchanged":
            reloads.add(item["name"] if item["method"] == "launchagent" else item.get("reload"))
        for old in item.get("replaces", []):
            path = expand(old)
            if path.is_file():
                result["retired"].append(str(path))
                if not check:
                    path.unlink()
    for name in sorted(set(record) - set(entries)):
        result["removed"].append(name)
        if not check:
            uninstall(name, record[name], result)
    if not check:
        for name, entry in entries.items():
            if entry.get("content") is not None:
                place(entry)
        for name in sorted(n for n in reloads if n and entries[n]["method"] == "launchagent"):
            try:
                reload(entries[name])
                result["reloaded"].append(name)
            except InstallError as e:
                result["errors"].append(f"{name}: {e}")
        save_record({name: {k: v for k, v in entry.items() if k != "content"} for name, entry in entries.items()})
    return {"check": check, **{k: v for k, v in result.items() if v}}


def manifest(root: Path) -> list[dict]:
    items = tomllib.loads((root / "install.toml").read_text()).get("item", [])
    names = [i["name"] for i in items]
    for item in items:
        if item["method"] not in METHODS:
            raise InstallError(f"{item['name']}: unknown method {item['method']!r}")
        if not (root / item["source"]).is_file():
            raise InstallError(f"{item['name']}: source {item['source']} is missing")
        if item["method"] == "launchagent" and "destination" not in item:
            raise InstallError(f"{item['name']}: a launchagent needs a destination")
        if item.get("reload") and item["reload"] not in names:
            raise InstallError(f"{item['name']}: reload names unknown item {item['reload']!r}")
    if len(set(names)) != len(names):
        raise InstallError("item names repeat")
    return items


def plan(item: dict, prev: dict | None, root: Path) -> tuple[dict, str, bool]:
    # What this item should look like once installed, whether that is new, changed, or unchanged, and whether its placed file drifted.
    source = root / item["source"]
    entry = {"method": item["method"], "source": item["source"], "source_hash": digest(source.read_bytes())}
    if item["method"] == "in-place":
        changed = prev is None or prev.get("source_hash") != entry["source_hash"]
        return entry, "installed" if prev is None else "changed" if changed else "unchanged", False
    content = render(source.read_text(), root).encode()
    dest = expand(item["destination"])
    entry.update(path=str(dest), hash=digest(content), label=plistlib.loads(content)["Label"], content=content)
    on_disk = digest(dest.read_bytes()) if dest.is_file() else None
    drifted = prev is not None and on_disk != prev.get("hash")
    if prev is None:
        return entry, "installed", False
    if on_disk != entry["hash"] or prev.get("hash") != entry["hash"]:
        return entry, "changed", drifted
    return entry, "unchanged", drifted


def render(template: str, root: Path) -> str:
    values = {"home": str(HOME), "repo": str(root)}

    def fill(m: re.Match) -> str:
        if m.group(1) not in values:
            raise InstallError(f"unknown placeholder {m.group(0)}")
        return values[m.group(1)]

    return PLACEHOLDER.sub(fill, template)


def place(entry: dict) -> None:
    dest = Path(entry["path"])
    dest.parent.mkdir(parents=True, exist_ok=True)
    plist = plistlib.loads(entry["content"])
    # launchd will not create the directories of the log paths it is given, so the job would never start.
    for key in ("StandardErrorPath", "StandardOutPath"):
        if key in plist:
            Path(plist[key]).parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    tmp.write_bytes(entry["content"])
    tmp.replace(dest)


def uninstall(name: str, entry: dict, result: dict) -> None:
    if entry["method"] != "launchagent":
        return
    launchctl("bootout", f"{domain()}/{entry['label']}")
    path = Path(entry["path"])
    if path.is_file():
        if digest(path.read_bytes()) != entry.get("hash"):
            result["drift"].append(name)
        path.unlink()


def reload(entry: dict) -> None:
    target = domain()
    launchctl("bootout", f"{target}/{entry['label']}")
    proc = launchctl("bootstrap", target, entry["path"])
    if proc.returncode != 0:
        raise InstallError(f"launchctl bootstrap: {(proc.stderr or proc.stdout).strip()}")


def domain() -> str:
    # A desktop login has a gui domain; a Mac reached only over SSH has just the user domain.
    uid = os.getuid()
    return f"gui/{uid}" if launchctl("print", f"gui/{uid}").returncode == 0 else f"user/{uid}"


def launchctl(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["launchctl", *args], capture_output=True, text=True)


def expand(path: str) -> Path:
    return HOME / path[2:] if path.startswith("~/") else Path(path)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def load_record() -> dict:
    try:
        return json.loads(RECORD.read_text())["items"]
    except (OSError, ValueError, KeyError):
        return {}


def save_record(items: dict) -> None:
    RECORD.parent.mkdir(parents=True, exist_ok=True)
    tmp = RECORD.with_suffix(".tmp")
    tmp.write_text(json.dumps({"at": now(), "items": items}, indent=2) + "\n")
    tmp.replace(RECORD)
