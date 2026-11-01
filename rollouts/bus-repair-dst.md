# Rollout Plan: bus-repair, dst

## What it does to the live system

- The headersHelper [.claude/hooks/bus-token](../.claude/hooks/bus-token) reads its Claude's start as now less `ps -o etime=`, not by parsing `ps -o lstart` as local time, so a Session whose Claude started in the hour daylight saving time repeats gets its pane token again.
- No bus state, op, MCP tool, or server job changes; nothing else in the code read process times from local text.

## State migration

- None: the helper only reads the pane token files; their shape and writer are unchanged.

## Bring-up after Landing

- Overwatcher: `land` the worker (MCP `land`, `head` as approved).
- Nothing restarts: Claude Code runs the main checkout's helper afresh for every header it needs (at connect, and again after any 401), so the next bus tool call of any bare Session uses the landed code.
- Maintainer: `agents_check` (MCP) and confirm no agent is listed for a missing identity or claim that the fix should have cleared.
- Maintainer: from the main checkout, `HERDR_PANE_ID=<Overwatcher's pane, from mcp__bus__where> .claude/hooks/bus-token` with `COORD_AGENT_TOKEN` unset prints an `Authorization` header, not `{}` (read only; unchecked from a Herdr pane other than the Overwatcher's own, since the helper finds the Claude above the shell that runs it: run from the Maintainer's pane it checks the Maintainer's start against the Overwatcher's pane file, so a `{}` there is not a failure by itself).
- Maintainer: `work_close` k13 with `covered by bus-repair-dst: the headers test no longer depends on the Claude above it`.

## Tested without live state

- `mise run test` (755 passed) on the test sandbox bus, `COORD_BUS_DIR` pointed at it for the helper.
- `test_a_claude_started_in_the_repeated_dst_hour_still_gets_its_pane_token`: TZ America/Los_Angeles, a fake ps tree with a Claude started at the first 01:41:16 on 2026-11-01, its pane file written 30 s later; the token is found.
- `test_ps_elapsed_time_reads_every_form`, `test_the_headers_helper_refuses_a_pane_token_older_than_its_session`, and the headers test with the start faked, so it passes inside an agent pane.
- `claude_started()` run read-only in this worker's own pane gave a start 83 s before now, matching its ps elapsed time; no bus or tmp/ touched.

## Rollback

- Maintainer: `git -C <main checkout> revert <the fix commit's landed hash>` on a branch, then the Overwatcher lands it as usual; no state to restore.
