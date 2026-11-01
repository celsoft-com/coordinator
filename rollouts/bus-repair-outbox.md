# Rollout Plan: bus-repair, piece outbox

Found by architect-meetings-p6: the Outbox (Session control held for an agent: a Plan Handoff's `/exit`, `coord stop`'s `/exit` behind a Dialog, `launch.set_model`'s `/model`, and `architect.call_meeting`'s `/remote-control architect`) was flushed only by Coordinator Watchers (`watch.roster_step` calling `agents.flush_all`), so with no `coord watch` running, nothing queued was ever typed. Live proof: `$MAIN/tmp/outbox.json` holds two `/exit`s from 15:33 and 19:05 UTC yesterday and one empty entry, none delivered.

## What it does to the live system

- **The Outbox moves onto the bus** ([outbox.py](../src/coordinator/outbox.py)): `outbox` in the bus state, per pane, each entry `{id, at, text, session}`; `outbox_seq` numbers them; `outbox_dropped` keeps the last 50 dropped entries with why. New bus ops `outbox.add`, `outbox.take`, `outbox.put_back`, `outbox.import`; `outbox.py` is added to `routing.BUS_FILES`, so this Landing records Diagram Debt for the Architect.
- **Why it moves, not stays a file:** DESIGN.md gives every state one owner and the bus is the one authority on system state; `tmp/outbox.json` predates the bus. On the bus it is held by the process that types it (the web server), needs no second file lock, shows in the bus state for diagnosis, and every test gets it on the private bus without patching a path.
- **New server job `outbox`** in `jobs.registry`, every 3 seconds, the Outbox's one typist. With the Outbox empty it asks Herdr nothing. Otherwise one `herdr agent list`, then per pane, in order: drop an entry whose Session has left the pane (or whose pane has no agent), never typing it to the next Session there; stop at a pane that is not at its prompt or shows a Dialog on screen; hold any slash command until the turn has ended (main's rule from architect-meetings p6); take the entry off the bus, then type it; on a Herdr refusal put it back first in line.
- **Who may queue:** the system, the Overwatcher, or the agent whose pane it is (a Planner's own handoff `/exit`); any other agent is refused, since typing into a pane is denied to every agent. Only the system (the job) takes, puts back, or imports.
- **Watchers stop flushing.** `coord watch` no longer prints `delivered=<pane> text=...` lines; what was typed or dropped is bus state.
- **Removed:** `agents.outbox`, `agents.flush`, `agents.flush_all`, `agents.queue`, `agents.send`, `agents.deliver`, `agents.OUTBOX`. `agents.send` was the other typist (only `coord stop` used it, with `hold=0`); `agents.deliver` had no caller left since messages moved onto the bus. `coord stop` on a Coordinator behind a Dialog now queues `/exit` with `outbox.queue` and says the outbox job types it.
- **Docs.** CLAUDE.md (new Outbox bullet, Planning Agents), GLOSSARY.md (Outbox). DESIGN.md is the Architect's and is untouched.

## Guards the old flush made, and where each now reads from

| Old check (`agents.flush` under the file lock) | Now |
| --- | --- |
| `at_prompt` right before every message: Herdr status not `blocked` and no Dialog on the visible screen | Same `agents.at_prompt`, right before every entry, in `_deliver` |
| Session control (any text starting `/`) waits until Herdr shows `idle` or `done` | Same, `TURN_ENDED` |
| A Herdr error on one pane skips that pane, others still flush | Same, per pane in `step`; the entry it was typing goes back first in line |
| The file lock kept two flushers from typing the same entry | One typist (the job's single thread), and an entry leaves the bus before it is typed |
| (none) | New: an entry is for the Session in its pane when queued, and is dropped once that Session leaves |

None dropped.

## Live state migration

The job's first pass with `tmp/outbox.json` present imports it (`outbox.migrate`), then moves the file to `tmp/bus/legacy/outbox.json` and removes `tmp/outbox.lock`. Each entry is bound to the Session Herdr shows in its pane at that moment; an entry with no text, or whose pane holds no agent, is not imported (typing a day-old `/exit` into whatever later holds a reused pane is the harm this avoids). Idempotent: a second run with the file gone does nothing; with the same file back (a crash between import and move), no entry is added twice (matched by pane, `at`, and text).

**Dry run, twice, on a copy.** Copies of `$MAIN/tmp/bus/state.json` (sha1 `712d1eaa...`, no `outbox` key) and `$MAIN/tmp/outbox.json` (the three entries above) at `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-bus-repair-outbox-seanodell-coordinator/fc79c32e-8fcc-4e0e-ac73-9d0adff2f705/scratchpad/copy/`. The script `.../scratchpad/scripts/dryrun.py` asserts `bus.DIR` is the copy, sets `outbox.LEGACY` to the copy's file, takes the live panes from the copy's own Herdr mirror (no Herdr call), and runs `outbox.migrate`. Run as `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID COORD_BUS_DIR=<copy>/bus uv run --quiet python -I <scratchpad>/scripts/dryrun.py <worktree> <copy>` from the worktree, three times (the third with the file restored):

```
added 0 pending {} file left False
added 0 pending {} file left False
added 0 pending {} file left False
```

- `w2D:pF` and `w2F:p1` (`/exit`) hold no agent in Herdr's view and no bus agent records either pane, so neither is imported; `w3:p1F` has empty text. The file landed in `<copy>/bus/legacy/outbox.json`. The live file was not touched by this (a Watcher rewrites it, so its mtime moves on its own).
- So on Landing the live Outbox starts empty and the three stale entries are kept only in `tmp/bus/legacy/outbox.json`.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-outbox` and effort `maintenance:bus-repair`. It runs the tests, fast-forwards main, installs, pushes, and publishes the landed files (Coordinators and the Overwatcher are told to restart their Watchers, since `src/` changed).
2. **Restart the web server so it runs the new job and ops (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. No MCP tool changed; nothing is started, restarted, or resumed for tools.
3. **Check the job (Maintainer).** `mise -C $MAIN run coord -- jobs` lists `outbox` `running` with `ok: true` and a `last` within seconds.
4. **Check the migration (Maintainer).** `ls $MAIN/tmp/outbox.json $MAIN/tmp/outbox.lock` both missing; `$MAIN/tmp/bus/legacy/outbox.json` present; `python3 -c "import json; s=json.load(open('$MAIN/tmp/bus/state.json')); print(s.get('outbox'), s.get('outbox_dropped'))"` prints `{} None` or `None None` (read-only; the server saves on every change).
5. **Watchers (each Coordinator, and the Overwatcher, as Landing tells them).** Restart `coord watch` / `coord overwatch` from the landed code. Until then an old Watcher may write an empty `tmp/outbox.json` again; the job moves it to legacy on its next pass, importing nothing.
6. **First real use (Maintainer).** At the next Plan Handoff or `/model` change, read `outbox` in `$MAIN/tmp/bus/state.json` as in step 4: the entry appears, then is gone within seconds of the agent reaching its prompt, and the agent got it. Unchecked live: no harmless Session control exists to queue just to watch it typed.

## How it was tested without live state

- `mise run test`: 643 passed (after rebasing onto main at `ca2f5d5`). New `tests/test_outbox.py`: a queued `/exit` waits for the turn to end, then is typed once and never again; a Dialog holds everything for its pane, then all go in order; the screen is checked even when Herdr does not say blocked; a Herdr refusal puts the entry back first while other panes still get theirs; an entry already taken is never typed; only the system, the Overwatcher, or the pane's own agent queues, and only the system takes; the old file moves onto the bus once, for the Session in each pane, skipping empty text and panes with no agent, idempotent across reruns; an entry whose Session left is dropped with why, never typed to the next Session; an empty Outbox asks Herdr nothing; the job is in the registry and runs bounded (`jobs.start(rounds=2)`, under conftest's job-thread guard). Updated: `test_architect_meeting` (`/remote-control architect` typed by `outbox.step` once the turn ends), `test_plans` (handoff `/exit` typed by `outbox.step` once the Planner is done), `test_stop`, `test_models`, `test_jobs`.
- Tests run on the private bus `tests/conftest.py` gives them; the migration ran only on copies.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit` each commit of this piece, newest first, then `mise run test`.
2. **Land the revert (Overwatcher).** `mcp__bus__land` with that worker and effort `maintenance:bus-repair`.
3. **Stop the web server (Maintainer).** `mise -C $MAIN run coord -- web stop`.
4. **State (Maintainer), with the server stopped.** Put anything still queued on the bus back as the old file and drop the bus keys: `python3 -c "import json; p='$MAIN/tmp/bus/state.json'; s=json.load(open(p)); json.dump({k: [{'at': e['at'], 'text': e['text']} for e in v] for k, v in s.get('outbox', {}).items()}, open('$MAIN/tmp/outbox.json', 'w'), indent=2); [s.pop(k, None) for k in ('outbox', 'outbox_seq', 'outbox_dropped')]; json.dump(s, open(p, 'w'), indent=2)"`. The legacy file stays in `tmp/bus/legacy/`, not restored, since its entries were never for the Sessions now in those panes. Unchecked: it rewrites the bus file directly, so only with the server down.
5. **Start the web server (Maintainer).** `mise -C $MAIN run coord -- web start`; Watchers flush the old file again once restarted, as Landing tells them.
