# Rollout Plan: bus-repair, ready-check

## What it does to the live system

- `land` refuses an unclean worktree naming each reason with its fix: mid-rebase (or merge, cherry-pick, revert), a detached head, and the uncommitted files (`system.unclean`), in place of "worktree has uncommitted changes".
- New repair tool `ready_check` (MCP `mcp__bus__ready_check`, `coord repair ready_check [agent]`): a worker checks its own worktree; it is refused unless clean, on its branch, not mid-rebase, with commits of its own, and on top of local main, else it returns branch, head, commits, and a `report` block to paste.
- roles/maintenance.md (item 10) has the worker run it and paste its report; roles/maintainer.md (item 10) has the Maintainer check `worker_diff`'s `uncommitted` and `branch` first.
- No bus state changes shape; no bus op is added or changed.

## State migration

- None: the tool reads git and the agent's existing bus record (`worktree`, else `cwd`).

## Bring-up after Landing

- Overwatcher: `land` with `effort maintenance:bus-repair`, `agent bus-repair-ready-check`, `head` as approved.
- Overwatcher: `run_list` with `live` true, and wait until it lists no running run, since a web restart marks a running run `lost`.
- Overwatcher: restart the web server (`mise run coord -- web restart` in its pane), since `ready_check` is in `repair.TOOLS`, which the server loads at start; the restart sends every open Session `notifications/tools/list_changed`.
- Maintainer: confirm the tool reached open Sessions by calling `mcp__bus__ready_check` with `agent` naming a running worker (or, with none running, see it listed among its tools); unchecked from a worker Session, since none can be started to check it.
- Maintainer: re-read roles/maintainer.md (Landing's `files` notice says so); running Maintenance Agents get the same notice for roles/maintenance.md.
- `land` itself needs no restart: it runs the landed CLI in a fresh process (`actions.py`).

## Tested without live state

- `tests/test_repair.py` on the test sandbox bus with the `live` fixture's temporary git repos: a clean rebased worker gets its head, commits, and report; a lead may check it and another Coordinator may not; uncommitted files, a detached head, and a main that moved are each refused naming the fix; a real conflicting rebase leaves the worktree mid-rebase, which both `ready_check` and `system.land` refuse naming mid-rebase, the detached head, and the uncommitted file; `coord repair ready_check` with no agent checks the caller's own worktree; the tool is listed over MCP.
- `mise run test` passes on the branch rebased onto local main.

## Rollback

- Maintainer: `git -C <main checkout> revert <code commit> <docs commit>`, then have the Overwatcher land the revert and restart the web server as above; no state to restore.
