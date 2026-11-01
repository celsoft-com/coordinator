# Rollout Plan: bus-repair, piece follow

Fix `coord web follow` crashing on its first pass (`TypeError: 'bool' object is not callable`), since restart-quiet left a local `down` hiding `web.down()`.

## What it does to the live system

- **`web.follow` only:** its local flag is renamed `reported_down`, so `down()` calls `web.down()` again; what it prints is unchanged (`web=down` once per real outage, never during a planned restart, then `web=up`).
- Nothing else changes: no bus op, MCP tool, state, or other process.

## Live state migration

None.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` for worker `bus-repair-restart-gap` on Maintenance Effort `bus-repair`; it answers with a run id and the result comes as a `run` message.
2. **Check main (Maintainer).** `git -C $MAIN log --oneline -3` shows this branch's two commits at the top.
3. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`, so the server runs landed code (follow itself runs in its own process, so this is only the usual bring-up).
4. **Restart web follow (Overwatcher).** Stop its running `web follow` Monitor (TaskStop) and start it again under Monitor: `mise run coord -- web follow`. Any crashed one is simply started again.
5. **Check (Maintainer).** Within a minute, `mise -C $MAIN run coord -- jobs` is unaffected, and the Overwatcher's Stop hook no longer asks for `web follow` (its Heartbeat `web-follow` is fresh). The Overwatcher's Monitor shows events.log lines and no `TypeError`.

## How it was tested without live state

- `mise run test` on the test's private bus. The new test `test_web_follow_runs_and_reports_only_a_real_outage` drives `web.follow` through six passes (up, a planned restart marked on the bus, up, a real outage over two passes, up) with `time.sleep` replaced, and checks exactly one `web=down` and one `web=up` and no `error=`; it fails on main before this fix (run with the fix stashed).

## Rollback

1. **Revert (Maintainer, through a Maintenance Agent and Landing as usual).** `git -C <worktree> revert --no-edit f0bc1fd`, landed with `mcp__bus__land`; this puts the crash back, so roll back only if the fix itself breaks something.
2. **Restart web follow (Overwatcher).** As in bring-up step 4.
