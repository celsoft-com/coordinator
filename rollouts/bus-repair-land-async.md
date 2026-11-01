# Rollout Plan: bus-repair, piece land-async

Bus gap found by the Overwatcher on 2026-11-01 07:14: `mcp__bus__land` returned `The operation timed out` while the land ran on and succeeded.

## Claude Code's MCP tool timeout

- **Measured:** both of the Overwatcher's `mcp__bus__land` calls (07:13:03 and 07:17:59) got `The operation timed out.` 60.1 seconds after the call, from its transcript's tool_use and tool_result timestamps; every other bus tool answered in under a second.
- **Source (Claude Code 2.1.316 binary):** an HTTP MCP server has a per-request fetch budget and a tool-call watchdog; a per-server `timeout` in `.mcp.json` "overrides the MCP_TOOL_TIMEOUT environment variable for this server. Hard wall-clock limit per call; progress notifications do not extend it", and a host-set HTTP request timeout is "capped at 5 minutes". Neither `MCP_TOOL_TIMEOUT` nor a `timeout` is set anywhere here, so the 60 seconds is the default.
- **So:** raising it would still leave a land with its tests (several minutes) at risk, and it would have to be set in `.mcp.json` and every `--mcp-config`; this piece does not rely on it.

## What it does to the live system

- **New module [runs.py](../src/coordinator/runs.py)** (in `routing.BUS_FILES`, so this Landing records Diagram Debt). Every tool in `busserver.LOCAL` (repair, Architect, and action tools) now runs through `runs.call` in a thread of its own:
  - `actions.check` first refuses, at once as before, a role, scope, target, or argument the caller may not use.
  - A call finished within 40 seconds (`runs.ANSWER_SECONDS`) answers exactly as before, with no bus write.
  - `land` (`runs.DETACHED`) answers at once, and any other call still running at 40 seconds answers, with `{"run": "r<N>", "tool": ..., "running": true, "result": "comes to <caller>'s inbox ..."}`.
  - Its result comes to the caller as a `run` message from `bus`: `r<N> land agent=<worker>: done: <the land's JSON>` or `refused: <why>`, and for a tool scoped to an Effort, in that Effort's Journal as `<tool>-started` then `<tool>-done` or `<tool>-refused` (with `why`).
  - The same call while one runs is refused naming it (a land by its worker; other tools by all their arguments).
  - At web server start, a run still `running` is marked `lost`, its caller told it may have finished or partly run, and its Journal logged `<tool>-lost` (`runs.restarted`, beside `wake.restarted`).
- **Every other MCP tool can outlast the cut only through `LOCAL`**: `spawn`, `work_start`, `retire` (both the action and the repair tool), `rotate`, `checkin`, `tell` (revives a Reaped Agent), `maintainer`, `launch`, `new`, `stop`, `plan_new`, `plan_resume`, `harness` (start, audit, close), `quality` (review), `adopt`, `settle`, `architect_stop`, and `restart_overwatcher`. All now get the same shape when they run past 40 seconds, so none needs proving one by one. `architect_start` only queues and `architect_meet` starts its meeting in a background thread already; both answer in time. The bus ops in `busserver.TOOLS` run in memory under the lock and answer in milliseconds.
- **Guards kept:** the land still runs the same landed CLI in its own process (`actions.execute`, killed at `actions.TIMEOUT`, 900 seconds, with the same "may have partly run" refusal), with the same role, scope, and lead checks, now made twice (in `actions.check` before the run, and in `actions.run`).
- **New bus state:** `runs` (the newest 50 finished, every running one) and `run_ids`, written only by the web server (ops `run.detach`, `run.end`, `run.restarted`, `run.list`; any agent caller is refused).
- **Docs:** CLAUDE.md (Long tool calls), the overwatch skill step 4 and roles/maintainer.md step 14 say land answers with a run id and where its result comes. The land tool's description says so too, so the served tool list changes and every open Session is sent `notifications/tools/list_changed`.

## Live state migration

None. The new keys are created on the first detached run; old code ignores them.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-land-async` and effort `maintenance:bus-repair`. The server still runs the old code, so this one call will again say `The operation timed out` after 60 seconds while the land runs on: wait two minutes, then read `mcp__bus__journal` with effort `maintenance:bus-repair` for the `landed` entry for `bus-repair-land-async` (or the Maintainer's report). Do not land it again.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`, the one way to restart it, so it serves `runs.py` and the new tool list, and no outage is reported. None is started, restarted, or resumed for the tool change: the list_changed notice brings it.
3. **Check it is up (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job `running`, `ok: true`; `tail -5 $MAIN/tmp/web/events.log` shows the restart and no traceback.
4. **Check an open Session got the new tool list (Maintainer).** In the Maintainer's own Session, load `mcp__bus__land` with ToolSearch (`select:mcp__bus__land`): its description ends `Answers at once with its run id r<N>; ...`. Unchecked from a worker: a Session whose stream gave up gets it at its next start.
5. **Check the shape live (Maintainer, then Overwatcher).** At the next land the Overwatcher's `mcp__bus__land` answers within a second with `{"run": "r<N>", "running": true, ...}`, a `run` message `r<N> land agent=<worker>: done: ...` reaches its Inbox, and the Maintenance Effort's Journal shows `land-started` then `land-done`. Until then a refused case can be seen safely: the Overwatcher lands a worker that is not on the Roster, e.g. `mcp__bus__land` with agent `no-such-worker` and effort `maintenance:bus-repair`; it answers with a run id and the `run` message says `refused: ...` (`land-refused` in the Journal). Unchecked: depends on the Overwatcher's live Session.

## How it was tested without live state

- `mise run test`: 710 passed. New `tests/test_runs.py` drives the real bus server over HTTP on the private test bus, with `actions.execute` held by a test Event: a land answers at once with its run id; a second land of the same worker is refused naming it; on release the run message and the Journal entries `land-started`, `land-done` arrive; a refused land reports `refused: <why>` and `land-refused` with it; a coordinator's land is refused at once without running; a `spawn` past a shortened `ANSWER_SECONDS` answers with its run id and its result comes to the inbox; a fast `status` answers as before and records no run; a run left running is marked lost and told at restart; an agent may not record runs. `tests/test_wake.py` now expects `run.restarted` at server start.
- No code ran against the main checkout's `tmp/` or the live bus.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit` this piece's commits, newest first (`git log --oneline --grep "piece land-async" main`), then `mise run test`, and ask the Overwatcher to land that branch (it will time out as before; read the Journal).
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`.
3. **State.** Nothing to undo: `runs` and `run_ids` on the bus are ignored by the old code. A run still `running` at the revert never reports; its land's own `landed` Journal entry still tells.
