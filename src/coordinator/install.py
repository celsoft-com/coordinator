import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

from coordinator.effort import ROOT, now

HOME = Path.home()
RECORD = ROOT / "tmp" / "install" / "record.json"
METHODS = ("in-place", "launchagent", "json-keys", "file", "symlink")
TRANSIENT = ("content", "owned", "drop", "merged", "strip")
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
    entries, reloads, writes = {}, set(), []
    for item in items:
        entry, status, drifted = plan(item, record.get(item["name"]), root)
        entries[item["name"]] = entry
        result[status].append(item["name"])
        if drifted:
            result["drift"].append(item["name"])
        if status != "unchanged":
            writes.append(item["name"])
            reloads.add(item["name"] if item["method"] == "launchagent" else item.get("reload"))
        for old in item.get("replaces", []):
            if gone := retire(old, check, keep=entry.get("target")):
                result["retired"].append(gone)
    for name in sorted(set(record) - set(entries)):
        result["removed"].append(name)
        if not check:
            uninstall(name, record[name], result)
    if not check:
        for name in writes:
            if entries[name]["method"] != "in-place":
                try:
                    place(entries[name])
                except InstallError as e:
                    result["errors"].append(f"{name}: {e}")
                    # Not placed, so the record keeps what was there before and the next install tries again.
                    if name in record:
                        entries[name] = record[name]
                    else:
                        del entries[name]
        for name in sorted(n for n in reloads if n and entries[n]["method"] == "launchagent"):
            try:
                reload(entries[name])
                result["reloaded"].append(name)
            except InstallError as e:
                result["errors"].append(f"{name}: {e}")
        save_record({name: {k: v for k, v in entry.items() if k not in TRANSIENT} for name, entry in entries.items()})
    return {"check": check, **{k: v for k, v in result.items() if v}}


def manifest(root: Path) -> list[dict]:
    items = tomllib.loads((root / "install.toml").read_text()).get("item", [])
    names = [i["name"] for i in items]
    for item in items:
        if item["method"] not in METHODS:
            raise InstallError(f"{item['name']}: unknown method {item['method']!r}")
        source = root / item["source"]
        if not (source.exists() if item["method"] in ("symlink", "in-place") else source.is_file()):
            raise InstallError(f"{item['name']}: source {item['source']} is missing")
        if item["method"] != "in-place" and "destination" not in item:
            raise InstallError(f"{item['name']}: a {item['method']} item needs a destination")
        if item.get("merge") and item["method"] != "json-keys":
            raise InstallError(f"{item['name']}: merge applies only to json-keys")
        if item.get("reload") and item["reload"] not in names:
            raise InstallError(f"{item['name']}: reload names unknown item {item['reload']!r}")
    if len(set(names)) != len(names):
        raise InstallError("item names repeat")
    return items


def plan(item: dict, prev: dict | None, root: Path) -> tuple[dict, str, bool]:
    # What this item should look like once installed, whether that is new, changed, or unchanged, and whether its placed file drifted.
    source = root / item["source"]
    entry = {"method": item["method"], "source": item["source"], "source_hash": source_digest(source)}
    if item["method"] == "in-place":
        changed = prev is None or prev.get("source_hash") != entry["source_hash"]
        return entry, "installed" if prev is None else "changed" if changed else "unchanged", False
    dest = expand(item["destination"])
    if item["method"] == "symlink":
        entry.update(path=str(dest), target=str(source))
        if prev is None:
            return entry, "installed", False
        on_disk = os.readlink(dest) if dest.is_symlink() else None
        changed = on_disk != entry["target"] or prev.get("target") != entry["target"] or prev.get("source_hash") != entry["source_hash"]
        return entry, "changed" if changed else "unchanged", on_disk != prev.get("target")
    if item["method"] == "json-keys":
        source_data = render_values(json.loads(source.read_text()), root)
        merge = set(item.get("merge", []))
        whole = {k: v for k, v in source_data.items() if k not in merge}
        merged = {k: units_of(k, v) for k, v in source_data.items() if k in merge}
        units = {k: [unit_id(k, u) for u in us] for k, us in merged.items()}
        prev_units = (prev or {}).get("units", {})
        entry.update(path=str(dest), keys=sorted(whole), units=units, hash=keys_digest({"keys": whole, "units": merged}), owned=whole, merged=merged,
                     drop=sorted(set((prev or {}).get("keys", [])) - set(whole) - merge),
                     strip={k: [list(u) for u in {tuple(u) for u in prev_units.get(k, []) + units.get(k, [])}] for k in set(prev_units) | set(units)})
        if prev is None:
            return entry, "installed", False
        current = read_json(dest)
        # Drift is judged on what the last install wrote; whether to write is judged on what this one owns.
        drifted = owned_digest(current, prev) != prev["hash"]
        live = owned_digest(current, entry)
        gone = any(u not in units.get(k, []) for k, us in prev_units.items() for u in us)
        return entry, "changed" if live != entry["hash"] or prev["hash"] != entry["hash"] or entry["drop"] or gone else "unchanged", drifted
    content = render(source.read_text(), root).encode()
    entry.update(path=str(dest), hash=digest(content), content=content)
    if item["method"] == "launchagent":
        entry["label"] = plistlib.loads(content)["Label"]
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


def render_values(value, root: Path):
    # Placeholders are filled in string values only, so a brace in the JSON's structure is never touched.
    if isinstance(value, str):
        return render(value, root)
    if isinstance(value, dict):
        return {k: render_values(v, root) for k, v in value.items()}
    if isinstance(value, list):
        return [render_values(v, root) for v in value]
    return value


# A merged key is shared: the harness owns single entries in it. In hooks an entry is a handler, known by its command;
# in any other merged key (enabledPlugins) it is one name and its value.
MISSING = {"missing": True}


def units_of(key: str, value: dict) -> list:
    return hook_units(value) if key == "hooks" else sorted([name, v] for name, v in value.items())


def unit_id(key: str, unit: list) -> list:
    return [unit[0], unit[2]["command"]] if key == "hooks" else [unit[0]]


def found_entries(key: str, value: dict, ids: list) -> list:
    return found_units(value, ids) if key == "hooks" else sorted([name, value.get(name, MISSING)] for (name,) in ids)


def hook_units(hooks: dict) -> list:
    # One unit per hook handler, as [event, matcher, handler]; the harness owns a handler by its command.
    units = [[event, group.get("matcher"), handler] for event, groups in hooks.items() for group in groups for handler in group.get("hooks", [])]
    return sorted(units, key=lambda u: (u[0], u[2].get("command", "")))


def found_units(hooks: dict, ids: list) -> list:
    found = []
    for event, command in ids:
        hit = next(([event, g.get("matcher"), h] for g in hooks.get(event, []) for h in g.get("hooks", []) if h.get("command") == command), [event, None, {"command": command, "missing": True}])
        found.append(hit)
    return sorted(found, key=lambda u: (u[0], u[2].get("command", "")))


def owned_digest(current: dict, entry: dict) -> str:
    # What of `current` the entry owns: its whole keys, and only its own handlers in a merged key.
    if "units" not in entry:  # recorded before merged keys existed: every key was owned whole
        return keys_digest({k: current[k] for k in entry["keys"] if k in current})
    whole = {k: current[k] for k in entry["keys"] if k in current}
    return keys_digest({"keys": whole, "units": {k: found_entries(k, current.get(k) or {}, ids) for k, ids in entry["units"].items()}})


def keys_digest(owned: dict) -> str:
    return digest(json.dumps(owned, sort_keys=True, separators=(",", ":")).encode())


def read_json(path: Path) -> dict:
    return json.loads(path.read_text()) if path.is_file() else {}


def write_keys(path: Path, owned: dict, drop: list[str], merged: dict | None = None, strip: dict | None = None) -> None:
    # Read at write time, so keys Claude Code or Sean changed since the plan are kept; the file holds settings, so it stays 600.
    data = {k: v for k, v in read_json(path).items() if k not in drop}
    data.update(owned)
    for key in set(merged or {}) | set(strip or {}):
        # In a merged key only the harness's own entries move: earlier and current ones come out, current ones go back in.
        out = {tuple(u) for u in (strip or {}).get(key, [])}
        if key != "hooks":
            entries = {name: v for name, v in (data.get(key) or {}).items() if (name,) not in out}
            entries.update({name: v for name, v in (merged or {}).get(key, [])})
            if entries:
                data[key] = entries
            else:
                data.pop(key, None)
            continue
        hooks = {}
        for event, groups in (data.get(key) or {}).items():
            if not any((event, h.get("command")) in out for g in groups for h in g.get("hooks", [])):
                hooks[event] = groups
                continue
            kept = [{**g, "hooks": [h for h in g.get("hooks", []) if (event, h.get("command")) not in out]} for g in groups]
            if kept := [g for g in kept if g["hooks"]]:
                hooks[event] = kept
        for event, matcher, handler in (merged or {}).get(key, []):
            hooks.setdefault(event, []).append({**({"matcher": matcher} if matcher is not None else {}), "hooks": [handler]})
        if hooks or data.get(key):
            data[key] = hooks
        if not hooks:
            data.pop(key, None)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def place(entry: dict) -> None:
    dest = Path(entry["path"])
    if entry["method"] == "symlink":
        if dest.is_symlink():
            dest.unlink()
        elif dest.exists():
            raise InstallError(f"{dest} exists and is not a symlink; move it aside first")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.symlink_to(entry["target"])
        return
    if entry["method"] == "json-keys":
        return write_keys(dest, entry["owned"], entry["drop"], entry["merged"], entry["strip"])
    dest.parent.mkdir(parents=True, exist_ok=True)
    if entry["method"] == "launchagent":
        plist = plistlib.loads(entry["content"])
        # launchd will not create the directories of the log paths it is given, so the job would never start.
        for key in ("StandardErrorPath", "StandardOutPath"):
            if key in plist:
                Path(plist[key]).parent.mkdir(parents=True, exist_ok=True)
    # A real file replaces whatever was there, a symlink included; a regular file keeps its mode.
    mode = dest.stat().st_mode & 0o777 if dest.is_file() and not dest.is_symlink() else 0o644
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    tmp.write_bytes(entry["content"])
    os.chmod(tmp, mode)
    tmp.replace(dest)


def uninstall(name: str, entry: dict, result: dict) -> None:
    if entry["method"] == "json-keys":
        path = Path(entry["path"])
        if owned_digest(read_json(path), entry) != entry.get("hash"):
            result["drift"].append(name)
        if path.is_file():
            write_keys(path, {}, entry["keys"], strip=entry.get("units", {}))
        return
    if entry["method"] == "in-place":
        return
    if entry["method"] == "symlink":
        path = Path(entry["path"])
        if path.is_symlink():
            if os.readlink(path) != entry["target"]:
                # Pointed somewhere else since, so it is someone else's link now.
                result["drift"].append(name)
                return
            path.unlink()
        return
    if entry["method"] == "launchagent":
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


def retire(spec: str, check: bool, keep: str | None = None) -> str | None:
    """Remove one old copy named in `replaces`: a file, a symlink, a directory, or `file.json#dotted.key`; say what went.

    A symlink already pointing at `keep` is this item's own install at the old path, so it stays.
    """
    where, _, key = spec.partition("#")
    path = expand(where)
    if keep and path.is_symlink() and os.readlink(path) == keep:
        return None
    if key:
        if not path.is_file():
            return None
        data = json.loads(path.read_text())
        *parents, last = key.split(".")
        node = data
        for part in parents:
            node = node.get(part) if isinstance(node, dict) else None
        if not isinstance(node, dict) or last not in node:
            return None
        if not check:
            del node[last]
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
            os.chmod(tmp, path.stat().st_mode & 0o777)
            tmp.replace(path)
        return f"{path}#{key}"
    if path.is_symlink() or path.is_file():
        if not check:
            path.unlink()
    elif path.is_dir():
        if not check:
            shutil.rmtree(path)
    else:
        return None
    return str(path)


def expand(path: str) -> Path:
    return HOME / path[2:] if path.startswith("~/") else Path(path)


def source_digest(path: Path) -> str:
    if path.is_file():
        return digest(path.read_bytes())
    h = hashlib.sha256()
    for f in sorted(p for p in path.rglob("*") if p.is_file() and "__pycache__" not in p.parts):
        h.update(str(f.relative_to(path)).encode() + b"\0" + f.read_bytes() + b"\0")
    return h.hexdigest()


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
