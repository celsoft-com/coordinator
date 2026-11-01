# Rollout Plan: bus-repair, gap 6

DESIGN.md gap 6: the Architect is reachable on the bus. The Maintainer and every Planner reach the Architect directly, and it them; the lead that opened a Planner tells it before approval; agents that left on purpose drop out of `talks_to`.

## What it does to the live system

- **Linked roles.** `routing.LINKS` links the Architect, the Maintainer, and every Planner, whatever their leads, shown as `linked` in `talks_to`. An unapproved Planner reaches only the Architect; nobody else gains a route to it but its lead.
- **One place a route is decided.** `routing.relation(me, other)` returns linked, lead, agent, open, or none; `related` only drops agents that left and asks `relation` for the rest. Existing routes are unchanged (tests/test_routing.py).
- **Lead reaches an unapproved Planner.** The Overwatcher's `plan tell` to a Planner it opened is delivered; the Planner still may not answer it before approval, so `plan ask` before approval stays refused.
- **Agents that left drop out.** `routing.GONE` adds `stopped`, so a handed-off Planner or an Effort Sean stopped is gone from `talks_to` (a `send` to them was already refused by `holds`). An agent that exited unasked, failed, was throttled, or was reaped stays, since it comes back and reads its Inbox.
- **Handed-off Planner stops (cherry-picked 9cbc451 from maint/bus-repair-p4, with its `plan handoff` hunk from 4a1835a).** `plan handoff` moves the Planner to `stopping`; the waker loop's new `lifecycle.step` settles, as `stopped`, every `stopping` agent and every `running` Planner whose Plan is past draft, once the bus's Herdr mirror (under 30 seconds old) shows its pane empty, and drops its pending Wake-Up. An unasked exit is never settled there.
- **Architect liveness.** `liveness.LIMITS` gives `architect` 900 seconds, and the status loop reads every page's Roster (`Effort.every()`), so a transcript change by the Architect, a Harness Agent, or a Maintenance Agent is a sign of life. More agents' transcripts are read, but only their size and mtime unless they changed, and each status line is still redone at most once a minute.
- **Docs.** CLAUDE.md (Relationships and routing, Planning Agents, Liveness), roles/planner.md 16, roles/maintainer.md 26, roles/architect.md 16, the MCP `talks_to` description, FAILURES.md (four entries).

## Live state migration

No migration is written; the first waker pass after the web server restarts settles the handed-off Planners.

I dry-ran it on a copy, never the live `tmp/`. I copied `$MAIN/tmp/bus` and `$MAIN/tmp/plans` to my scratchpad (`.../scratchpad/copy`), deleted the copy's `server.json` and `lock`, and ran this worktree's `src` with system Python 3.13 (`PYTHONPATH=src`), `COORD_BUS_DIR=<copy>/bus`, `COORD_AGENT_TOKEN` and `COORD_AGENT_ID` unset, and `plans.PLANS` set to `<copy>/plans`. It called `lifecycle.step` at the copy's own mirror time (`herdr.at`), then `talks_to` for the Overwatcher, Maintainer, Architect, and each Planner. I ran it twice:

- **Run 1:** settled `planner-architect`, `planner-bus-diagram`, `planner-architect-meetings` as `stopped` (each Plan `executing`, each pane absent from the live mirror). The Overwatcher's `talks_to` went from those three Planners plus `harness-attribution`, `maintainer`, `architect` to only the last three.
- **Run 2:** settled nothing; every result the same as after run 1.
- **Maintainer:** `{"overwatch": "lead", "architect": "linked", "bus-repair-land": "agent", "bus-repair-gap6": "agent"}`; **Architect:** `{"maintainer": "linked", "overwatch": "lead"}`.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-gap6`. Landing tells the running Maintainer, Planners, and Architect to re-read their changed briefs and CLAUDE.md.
2. **Restart the web server on the landed code (Maintainer),** since routing and the waker loop run inside it.
   1. `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`.
   2. While it is down (a few seconds), sends and starts are refused, as with every server restart.
3. **Check the settle (Maintainer).** Within 10 seconds, `mise -C $MAIN run coord -- where planner-architect` (and `planner-bus-diagram`, `planner-architect-meetings`) shows `lifecycle` `stopped`.
4. **Check the Maintainer's route (Maintainer).** `mcp__bus__talks_to` lists `architect` as `linked`; `mcp__bus__send` to `architect` with "gap 6 landed: you reach the Maintainer and every Planner directly on the bus" is delivered, not refused.
5. **Check the Overwatcher's view (Overwatcher).** `mcp__bus__talks_to` no longer lists the three handed-off Planners.
6. **Check the Architect's liveness (Overwatcher).** `mcp__bus__failures` raises no new `silent` Failure for `architect` while it works; close f8 and f10, if still open, with `mcp__bus__failure_close` naming this fix.
7. **Tell the Overwatcher (Maintainer).** Through `mcp__bus__send`: gap 6 is live; the Architect, Maintainer, and Planners talk directly, and `plan tell` reaches an unapproved Planner.

## How it was tested without live state

- `mise run test`: 477 passed, on the private bus `tests/conftest.py` gives every test.
- **tests/test_routing.py:** the Architect, Maintainer, and an unapproved Planner reach each other and send; the Maintainer gains no route to the Planner; the Overwatcher tells an unapproved Planner it opened, which may not answer; a stopped Planner drops out of `talks_to` while an exited Coordinator stays; every earlier route unchanged.
- **tests/test_liveness.py:** the Architect is not flagged at five minutes and is at fifteen; a transcript change by an agent on the Architect page and on a Maintenance page marks it seen (this test fails on the old `members`).
- **tests/test_lifecycle.py:** a stopping agent and a running handed-off Planner with empty panes settle as stopped; a starting Planner and an unasked exit do not; a stale or failed mirror settles nothing.
- **tests/test_plans.py:** `plan handoff` leaves the Planner `stopping`, and `lifecycle.step` settles it `stopped` once its pane is gone.
- The dry run above, twice, on a copy.

## Rollback

1. **Code and docs (a Maintenance Agent's revert branch, landed by the Overwatcher).** `git revert --no-edit` every commit of maint/bus-repair-gap6, newest first, by their landed hashes, then `mise run test`; the Overwatcher runs `mise run coord -- --maintenance bus-repair land <revert worker>`.
2. **Web server (Maintainer).** Step 2 of Bring-up again, so the server runs the reverted code.
3. **State (none needed).** The Planners settled as `stopped` really exited, and old code reads `stopped` as it always has: it lists them in `talks_to` again and `holds` refuses a send to them. Nothing else was written.
