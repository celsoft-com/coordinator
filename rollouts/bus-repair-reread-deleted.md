# Rollout Plan: bus-repair, piece reread-deleted

## Effect on the live system

- A landing's files message names each file the landing deleted under `Deleted, so no longer read:` and never under `Re-read now:`.
- `coord land` (run in a fresh process from main) returns `deleted` and passes it to the `publish` op only when the landing deleted something, so this landing's own publish works against the server still on the old `publish`.
- The `publish` op takes a new optional `deleted` argument; it is not an MCP tool, so no tool list changes.
- A detached run (a land) now stays running, so the same call stays refused, until its result is given and its files removed; before, it was freed a moment earlier, which flaked `tests/test_runs.py` and refused the first land of this piece. Loaded by the same web restart.
- No state shape change on the bus.

## State migration

- None.

## Bring-up (after Landing)

1. Maintainer: `mcp__bus__run_list` with `live` true, and wait until it is empty, since a restart marks a running run lost.
2. Maintainer: ask the Overwatcher to run `coord web restart` from the main checkout, so the server loads the new `routing.py`; until then a landing that deletes files would be refused at its publish step (the old op takes no `deleted`).
3. Maintainer: `mcp__bus__pause_show` returns as before (the server answers with the new code).
4. Maintainer: at the next landing that deletes a file, read the told agent's files message (`mcp__bus__receipts` or ask it) and check the deleted file is under `Deleted, so no longer read:`.

No agent needs a restart or re-read beyond the usual FAILURES.md notice.

## Testing without live state

- `mise run test` (847 passed) in this worktree on the conftest sandbox bus.
- `tests/test_land.py` runs a real land in temp git repos that deletes `roles/coordinator.md` and a skill; `tests/test_routing.py` publishes a files change with `deleted`.

## Rollback

1. Maintainer: start a Maintenance Agent to `git revert --no-edit` the landed commits of this piece on a branch, and ask the Overwatcher to land it.
2. Then bring-up steps 1 to 3 above.
3. State: nothing to roll back.
