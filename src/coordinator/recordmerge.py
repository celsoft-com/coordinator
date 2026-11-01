"""The Failure Record's merge: two branches that each add an entry at the top of FAILURES.md's Entries merge with both kept, the
replayed branch's newest first, while any other change merges as git's own three-way merge would, conflicts included.

Three lands in a row were refused [worker] on 2026-11-01 because each worker's new entry conflicted with the one landed just before
it (FAILURES.md, 2026-11-01). `.gitattributes` names this driver for FAILURES.md and `GIT_CONFIG` defines it for the one git call
that needs it, Landing's rebase (`system.rebase`); without that definition git merges the file as plain text.

Run by git as a script (`python -I recordmerge.py %O %A %B`), so it imports only the standard library.
"""
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

MARKER = "## Entries\n"
DRIVER = "failure-record"

# The `git -c` arguments that define the driver for one git call; the command runs this file with the caller's own Python.
GIT_CONFIG = ["-c", f"merge.{DRIVER}.name=Failure Record entries, newest first",
              "-c", f"merge.{DRIVER}.driver={shlex.quote(sys.executable)} -I {shlex.quote(__file__)} %O %A %B"]


def merge(base: str, ours: str, theirs: str) -> str | None:
    """The merged record, with the entries each side added at the top of Entries placed first (theirs, the commit being replayed,
    above ours) and the rest merged three ways; None when the rest conflicts or a side has no Entries heading."""
    parts = [_split(text) for text in (base, ours, theirs)]
    if None in parts:
        return None
    known = {_heading(e) for e in parts[0][1]}
    (base_rest, _), (ours_rest, ours_new), (theirs_rest, theirs_new) = (_take_new(p, known) for p in parts)
    rest = _merge3(base_rest, ours_rest, theirs_rest)
    if rest is None:
        return None
    at = rest.index(MARKER) + len(MARKER)
    while rest.startswith("\n", at):
        at += 1
    return rest[:at] + "".join(theirs_new + ours_new) + rest[at:]


def _split(text: str) -> tuple[str, list[str]] | None:
    if MARKER not in text:
        return None
    head, body = text.split(MARKER, 1)
    lead, *entries = re.split(r"(?m)^(?=## )", body)
    return head + MARKER + lead, entries


def _heading(entry: str) -> str:
    return entry.split("\n", 1)[0]


def _take_new(part: tuple[str, list[str]], known: set[str]) -> tuple[str, list[str]]:
    # A side's new entries are those at the top whose heading base never had; each must end in a blank line to stand apart.
    head, entries = part
    n = 0
    while n < len(entries) and _heading(entries[n]) not in known:
        n += 1
    new = [e if e.endswith("\n\n") else e.rstrip("\n") + "\n\n" for e in entries[:n]]
    return head + "".join(entries[n:]), new


def _merge3(base: str, ours: str, theirs: str) -> str | None:
    with tempfile.TemporaryDirectory() as tmp:
        paths = [Path(tmp, name) for name in ("ours", "base", "theirs")]
        for path, text in zip(paths, (ours, base, theirs)):
            path.write_text(text)
        proc = subprocess.run(["git", "merge-file", "-p", "-q", *map(str, paths)], capture_output=True, text=True)
    return proc.stdout if proc.returncode == 0 else None


def main(base: str, ours: str, theirs: str) -> int:
    """git's driver contract: write the result to ours and exit 0, else leave git's own conflict markers there and exit nonzero."""
    merged = merge(*(Path(p).read_text() for p in (base, ours, theirs)))
    if merged is not None:
        Path(ours).write_text(merged)
        return 0
    proc = subprocess.run(["git", "merge-file", "-q", "-L", "ours", "-L", "base", "-L", "theirs", ours, base, theirs])
    return proc.returncode or 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:4]))
