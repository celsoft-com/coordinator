# Rollout Plan: bus-repair, piece failures-merge

Two pieces that each add a Failure Record entry land one after the other without a conflict.

## What it does to the live system

- **`.gitattributes`** (new, repo root): `FAILURES.md merge=failure-record`. Git reads it for every merge or rebase in this repo; where the driver is not defined (a worker's own rebase, Sean's terminal) git falls back to its plain text merge, exactly as today.
- **`recordmerge.py`** (new, [src/coordinator/recordmerge.py](../src/coordinator/recordmerge.py)): the driver, stdlib only, run by git as `python -I recordmerge.py %O %A %B`. It puts the entries each side added at the top of Entries first (the landing piece's above main's) and merges the rest of the file with `git merge-file`; on any remaining conflict it writes git's own conflict markers and exits nonzero, so git reports the conflict as before.
- **`system.rebase`** ([system.py](../src/coordinator/system.py)): Landing's rebase passes `recordmerge.GIT_CONFIG` (`git -c merge.failure-record.driver=...`), defining the driver for that one call with the committer's own Python and the landed `recordmerge.py` in the main checkout. Nothing is written to any git config.
- system.py is not in `routing.BUS_FILES`; no bus state, op, or MCP tool changes.
- **Docs:** CLAUDE.md (Landing), FAILURES.md entry.

## Live state migration

None.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-failures-merge`, effort `maintenance:bus-repair`, and the approved `head`. This land itself still rebases with the old code, since the committer runs main's landed code; if main gained a FAILURES.md entry since approval it is refused `[worker]` as before, and the Maintainer has the worker rebase.
2. **Nothing to restart.** Each Landing runs `system.rebase` in a fresh committer process from main's landed code, so the next land uses the driver. The web server need not restart (no tool, op, or job changed).
3. **Check (Maintainer).** `git -C $MAIN check-attr merge FAILURES.md` prints `FAILURES.md: merge: failure-record`. The first later land whose branch and main both added an entry lands with both entries kept, newest first: check with `git -C $MAIN log -1 -p -- FAILURES.md`.

## How it was tested without live state

- `mise run test` on conftest's private bus and temp dirs.
- tests/test_recordmerge.py: in a temp repo carrying this repo's `.gitattributes`, `system.rebase` rebases a worker that added an entry onto a main that added another, with no conflict, both kept, the worker's first, nothing else changed, and a clean worktree; a worker and main that edit the same existing entry differently are still refused `conflicts in FAILURES.md` with the worktree left at its head; a plain `git rebase` without the definition still conflicts (why Landing passes it); unit tests of `recordmerge.merge` for two new entries, a new entry beside a clean edit elsewhere, conflicting edits, and a file with no Entries heading.

## Rollback

1. **Revert (Maintainer, in a fresh Maintenance Agent's worktree, landed by the Overwatcher).** `git revert <the piece's commits, newest first>` on a branch from main, `mise run test`, then `mcp__bus__land` as in step 1.
2. **State:** none to undo; no git config was written.
