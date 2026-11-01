# Rollout Plan: bus-repair, piece usage-limit

The account's Claude usage limit froze every Session from about 09:12 to 09:50 UTC on 2026-11-01, and the waker raised 55 Failures (f12 to f66) for that one cause. This piece holds a Session the limit has stopped, collapses repeated Failures, and closes many Failures in one call.

## What it does to the live system

- **Usage-limit hold, new module [usage.py](../src/coordinator/usage.py)**, registered by `bus.py` and listed in `routing.BUS_FILES`, so this Landing records Diagram Debt for the Architect.
  - The waker loop (`wake.loop`, in the web server) runs `usage.step` first in each pass: it reads the visible screen (`herdr.visible`) of each agent in `starting`, `running`, or `released` with a pane, at most every 30 seconds per agent, and calls the bus only when what it sees differs from the bus record.
  - `screen.usage_limit` matches "You've hit your <N> limit · resets <time>" or "Usage limit reached · continuing automatically at <time>" in the bottom 10 rows only, so a limit long scrolled up never counts.
  - Op `usage.seen`: a new limit sets `usage_limit` on the agent's record (`at`, `limit`, `resets`, `failure`), raises one `usage-limit` Failure to its lead naming the reset time, and drops its pending Wake-Up. A cleared screen removes `usage_limit`, closes that Failure (`by: bus`, note `back at work: ...`), and records a sign of life (`seen`).
  - `holds.unreachable` (Sean's hold, or a usage limit) replaces `holds.held` in `wake.plan`, `liveness.plan`, `checks.plan` (reminders), `dialog.plan`, and `context.plan` (Rotation). Routing still uses `holds.held`, so messages to a frozen agent wait in its Inbox and wake it once it is released.
  - Cost: at most one `herdr` screen read per live agent per 30 seconds, and no bus write unless something changed.
- **Collapsed Failures, [failures.py](../src/coordinator/failures.py).** `raise_failure` for the same `kind` about the same `agent` to the same `to` while one is open adds to that one (`count`, `last`, newest text ending `(repeated: N times since <first>)`, extra fields such as a missed Wake-Up's `wake`) and delivers no new message; reminders carry the count in the text. Chosen generally for every kind, since every caller already treats one open Failure per agent and kind as the unit (`undelivered` and `overdue-reply` now share one open Failure per agent and recipient, naming the newest message).
- **Bulk close.** Op `failure.close` keeps `id` and adds `ids` (each an id, a comma list, or a range `f12-f66`, which takes every open Failure in it) and `agent` with optional `kind`. A bulk close closes each one the caller may (the agent it was sent to, the Overwatcher, or the system), names each it may not under `refused`, and is refused only when it closes none. MCP `failure_close` gains the same arguments (the tool's schema changed, so the restart notifies open Sessions). CLI: `coord failure-close f12-f66 <note>`, `coord failure-close f12,f14 <note>`, `coord failure-close --agent A [--kind K] <note>`.
- **Land tests run the branch's own code (first commit on the branch, at the Maintainer's urgent order).** The committer's child runs with `PYTHONPATH=<main>/src`, and land's `mise run test` inherited it, so pytest imported main's code (r21: `ImportError: cannot import name usage`). `mise-tasks/test` now unsets `PYTHONPATH` and `VIRTUAL_ENV`, and `system.landing` runs the tests with `system.own_code_env()`, which drops both. This land, run by main's buggy land, still picks up the fixed `mise-tasks/test` from the branch, so it tests the branch's code. `tests/test_own_code.py` fails when `coordinator` is imported from outside the tested checkout (checked: with `PYTHONPATH=<main>/src` and a raw `uv run`, it fails; through `mise run test`, it passes).
- **Docs.** CLAUDE.md (Failures, new Usage limits bullet), GLOSSARY.md (Failure), the overwatch and coordinate skills (bulk close), FAILURES.md entry. DESIGN.md is the Architect's and is untouched.

## Live state migration

None. New fields (`usage_limit` on an agent record; `count`, `last`, `wake` on a Failure) are added only as things happen. Failures already open stay as they are; the first repeat of one counts on it.

Dry run of the bulk close against a copy of the live bus, run twice:

- Copied `$MAIN/tmp/bus/state.json` (sha1 `19f0221b...`, 2026-11-01 ~10:20 UTC) alone, without `server.json`, to `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-bus-repair-usage-limit-seanodell-coordinator/d6ce0d55-0b56-4505-918c-b7f9ac57990e/scratchpad/bus-copy/`.
- On the live copy f12 to f66 are already all closed (14 missed-wake each for bus-repair-committer, overwatch, and maintainer, 12 for architect, 1 silent for overwatch), so the copy reopened all 55 first. The Overwatcher closed them one by one, so bring-up does not close them; the bulk close is for the next time.
- `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID COORD_BUS_DIR=<copy> mise run -q coord -- failure-close f12-f66 the usage limit froze every Session 09:12 to 09:50 UTC`: first run closed 55, f12 to f66, refused 0; second run refused `closed none: no open Failure matches` and changed nothing.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-usage-limit`, effort `maintenance:bus-repair`, and the head the Maintainer approved. It runs the tests, fast-forwards main, installs, pushes, and publishes the landed files.
2. **Check no run is live (Maintainer).** `mcp__bus__run_list` with `live: true` (the Maintainer sees its own; ask the Overwatcher for every one) shows none, since a restart marks a running run `lost`.
3. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`. The waker and every op run in the server, so this brings in the hold, the collapse, and the bulk close, and sends every open Session `notifications/tools/list_changed` for the changed `failure_close`. No agent is started, restarted, or resumed.
4. **Check the tool reached an open Session (Maintainer).** In its own Session, load `mcp__bus__failure_close` with ToolSearch: its schema lists `ids`, `agent`, and `kind`, and only `note` is required.
5. **Check the waker is not holding anyone falsely (Maintainer), a minute after step 3.** `mise -C $MAIN run coord -- failures` lists no `usage-limit` Failure while no pane shows the limit, and `mise -C $MAIN run coord -- where` shows no agent carrying `usage_limit`. `tail -20 $MAIN/tmp/web/events.log` shows the server serving with no tracebacks. A false hold is the rollback trigger.

## Tested without live state

- `mise run test`: 780 passed after rebasing onto main. New tests in [tests/test_usage.py](../tests/test_usage.py): the fixture screen parses with its reset time and no other fixture screen does; a limit scrolled up out of the bottom rows is not current; a frozen agent gets one Failure, no Wake-Up, no missed-wake, no silent Failure across 40 minutes, then its Failure closes itself and it is woken once the screen clears; a Wake-Up typed just before the limit was seen is never missed; three missed Wake-Ups make one Failure with `count` 3, the last wake id, and one message to the lead; bulk close by range (with a refused one named) and by agent and kind; the CLI forms.
- The fixture [tests/screens/usage_limit.txt](../tests/screens/usage_limit.txt) is built from the exact lines the Overwatcher read off the frozen panes, in Claude's layout; no capture of the real screen survives on this Mac (none in `~/.claude/projects` or `tmp/`). Unchecked against a live frozen pane: if the next usage limit's screen differs, `usage_limit` misses it and the old behavior (Wake-Ups, now collapsed into one Failure per agent) returns, which is safe.

## Rollback

1. **Revert (Maintainer, through a Maintenance Agent).** A worker branch from main with `git revert --no-edit <docs commit> <feat commit>` (the FAILURES.md and Rollout commit stays), landed as usual by the Overwatcher with `mcp__bus__land`; then the Maintainer runs `mise -C $MAIN run coord -- web restart`.
2. **State (Overwatcher).** Old code ignores `usage_limit`, `count`, `last`, and `wake`, so nothing needs removing. Close any open usage-limit Failure: `mcp__bus__failures`, then `mcp__bus__failure_close` with each id and a note (the old tool takes one `id` at a time).
