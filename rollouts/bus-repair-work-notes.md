# Rollout Plan: bus-repair, work-notes

## What it does to the live system

- `work start` (MCP `work_start`) now starts its worker with the item's text followed by every note on the item, each with its time and author, in the one opening message (`workqueue.task`).
- An item with no notes starts exactly as before.
- No bus state changes shape; no op is added or changed.

## State migration

- None: notes already live on every item (`notes` list); this only reads them.

## Bring-up after Landing

- Overwatcher: `land` the worker (MCP `land`, `head` as approved).
- Maintainer: nothing else. `work_start` runs the landed CLI in a fresh process per call (`actions.py`), so the next call uses the new code with no restart.
- Maintainer: check by `work_list` on the next item it starts, and confirm its worker's opening Task ends with `Notes on this piece, oldest first:` when the item has notes.

## Tested without live state

- `tests/test_workqueue.py::test_work_start_carries_the_items_notes_into_its_task_with_their_times` on the test sandbox bus; `spawn` is replaced, so nothing starts.
- The existing `test_work_start_spawns_the_items_text_as_its_task_in_one_call` still shows a note-free item's Task is its text alone.

## Rollback

- Maintainer: `git -C <main checkout> revert <commit>` for this piece's code commit, then have the Overwatcher land the revert as usual; no state to restore.
