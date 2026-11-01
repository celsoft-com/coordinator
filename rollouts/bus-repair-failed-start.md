# Rollout Plan: bus-repair, piece failed-start

At 07:19 on 2026-11-01 `coord work start k5` failed after setup, left `bus-repair-land-async` in `starting` holding a maintenance Slot, and its reason was hidden by `| tail -1`. Failure Record entry of the same date.

## What it does to the live system

- **A start waits for its pane's prompt.** `cli.spawn` (so `spawn`, `work start`, `maintainer`, `harness start|audit`, `architect.start`) calls `setup.ready(pane)` before `start_in_pane`: it polls `herdr.bare_shell` every 0.5 seconds for up to `setup.PROMPT_SECONDS` (60), then refuses naming the pane's foreground processes. A start in a fresh worktree now takes as long as mise's `.venv` creation, a few seconds.
- **A start that fails after setup cleans up.** `setup.undo` moves the agent to `failed` (`start failed: <why>`), raises a `start` Failure to its lead, and, for a worktree with no commits beyond other branches and no uncommitted files, runs `herdr worktree remove --workspace <ws> --force` (or `git worktree remove --force` with no workspace) and `git branch -D <branch>`; a worktree with work is kept and named. With no worktree, a pane at a bare shell is closed. The command exits `error: <name> did not start: <why>. It is failed and its slot is free; <what was removed or kept>`, which `work_start` and `spawn` return over MCP (in their `run` message when the call ran past `runs.ANSWER_SECONDS`). The Work Queue item stays `queued`, so a plain retry works.
- **Server ops ride out a server coming up.** `bus.Local.call` for a server op (`agent.start`, `agent.may_start`) raises `Busy` rather than `ServerDown` while another process holds the bus lock (a new server not yet published) or the bus's `server_restart` mark names a live process; `bus.Client` asks again for up to `RESTART_WAIT` (30 seconds). A refused connection to a server op is `Busy` too. With no lock holder and no restart mark it is still refused at once as the server down. `herdr.start_agent` turns a `Busy` past the wait into `StartRefused` naming it; `start_refusal` (Rotation's check) does the same.
- **Work Queue `closed`** (the Maintainer's addition to this piece). A new state `closed` with `why` (op `work.close`, MCP `work_close` with `id` and `note`, `coord work close <id> <why...>`), for the item's lead or the Overwatcher; a closed item leaves the queue and the Maintenance page, and refuses move, hold, and close. The `retire` repair tool (MCP and `coord repair retire --why`) refuses a worker still running an item (`work.of`) unless given `why`, then closes the item with `<worker> retired without a land: <why>`. `work start` notes `start failed: <reason>` on its item when the spawn fails; the item never left `queued`. The new MCP tool reaches open Sessions by the web restart's `tools/list_changed`, and `retire` gains a `why` property the same way.
- **`bus.Unanswered`** in any `coord` command prints `error: ...` instead of a traceback.
- **Docs.** CLAUDE.md (An agent starts with its Task; Bus), roles/maintainer.md rule 29, FAILURES.md.
- **Diagram Debt.** `bus.py` and `herdr.py` are in `routing.BUS_FILES`, so this Landing records a debt for the Architect Queue; no message to any agent.

## Live state migration

None. No bus key is added or rewritten; `server_restart` is read, already written by `web restart`. Existing items keep their states; `closed` is only ever set by `work.close`.

## Guards kept

No job moved. The Throttle check on every start (`agent.start` in the server, `limits.refusal`) is unchanged; a start still runs only in the web server.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-failed-start` and effort `maintenance:bus-repair`.
2. **Restart the web server (Maintainer).** It imported the old `cli`, `setup`, and `bus` (the Architect Queue job and `architect_meet` start Architects through `cli.spawn` in the server): `mise -C $MAIN run coord -- web restart`. CLI processes and MCP action tools pick up the code with no restart, since each runs the landed code fresh. No tool's schema changed, so no Session needs anything.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job `running`, `ok: true`. Check `work_close` is in your bus MCP tool list. Start the next queued Work Queue item with `mcp__bus__work_start` (not the CLI piped through `tail`): it returns `spawned` after the new pane's prompt shows (or, past 40 seconds, a run id whose result arrives as a `run` message, `runs.py`). If it fails, the reply or run message names why and `mcp__bus__agents_check` shows the agent `failed` with no worktree left.
4. **Close k2 (Maintainer).** Its worker `bus-repair-flaky-state-test` is already retired and found nothing to fix: `mcp__bus__work_close` with `id` `k2` and `note` `found nothing to fix; its worker was retired before work_close existed`. Check `mcp__bus__work_list` no longer shows k2. If the tool is not listed yet (a Session whose stream gave up), run `mise -C $MAIN run coord -- work close k2 found nothing to fix` from the Maintainer's Bash.
5. **Clear the debt (Architect Queue, by itself).** Nothing to run: the `architect` job takes the Diagram Debt this Landing records.

## How it was tested without live state

- `mise run test`: 719 passed, with new tests in tests/test_workqueue.py (close with why, the closed item refusing further changes, a failed start leaving its item queued with why), tests/test_repair.py (retire refuses a worker running an item without why, then closes it), and in tests/test_lifecycle.py (prompt wait; undo against a real temp git repo and worktree, both the removed and the kept case; the Slot free for a second `agent.request`), tests/test_workers.py (spawn failing after setup says why, the agent is failed and off the Roster, and the same spawn then succeeds), and tests/test_start.py (a server op waits while another process holds the lock or a restart is marked, refuses as down when neither, and `start_agent` refuses naming the wait).
- The cause was read, never reproduced live: the Maintainer's transcript (07:19:10 to 07:19:40), the bus record of `bus-repair-land-async` (setting-up 07:19:12, starting 07:19:14), the `throttle` job's `since` (07:19:12, the new server's start), and w44:p1's screen (`mise creating venv` above a prompt stamped 0:19:14 local). Read with `python3 -c` over a JSON load of `$MAIN/tmp/bus/state.json` and `grep` of the transcript; nothing was written.
- `git rev-list --count HEAD --not --exclude=<branch> --branches` was checked in the temp repo test: 0 on a fresh worktree branch, 1 after a commit.
- Unchecked: `herdr worktree remove --workspace <ws> --force` from `setup.clear` is the same command `cli.retire` already runs live; the 60-second prompt wait against a real pane was not run from a worker.

## Rollback

1. **Maintainer:** in a worktree off main, revert this piece's commits, newest first: `git revert --no-edit $(git log --format=%h --grep="piece failed-start" main)` (they carry the `Plan bus-repair, piece failed-start` line, so the hashes need not be known ahead), then ask the Overwatcher to land it.
2. **Overwatcher:** `mcp__bus__land` that worker.
3. **Maintainer:** `mise -C $MAIN run coord -- web restart`. A closed item stays closed after the revert (the old code only lists open states); reopen one by adding its piece again with `mcp__bus__work_add`. No other state to restore: agents this change moved to `failed` stay there, which the old code also allows to start again.
