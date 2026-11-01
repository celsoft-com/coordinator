# Rollout Plan: architect-meetings, piece p1

One fresh Architect: a second Architect start is refused by the bus, and every start is a new Session, never resumed.

## What it does to the live system

- **One way to start an Architect.** New `architect.start(task="")` in [architect.py](../src/coordinator/architect.py): reports one already running (`{"architect": "running"}`) and starts nothing; otherwise closes the bare shell pane the last one left, discharges it from the Architect page's Roster, settles its Lifecycle (an exit nobody asked for is raised as a Failure by `setup.settle_gone`; a `reaped` one moves to `exited`), and spawns a fresh Session in the main checkout, briefed with `roles/architect.md` and the Task as one message. p4's queue calls it with the review as `task`.
- **Never resumed, in code.** `launch.claude_args` raises `ValueError` for a resume of any role in `launch.FRESH_ONLY` (`architect`), so no path can resume one by mistake. The paths that used to:
  - `coord architect start`: now `architect.start()`; no more `resumed`.
  - `cli.revive` (`tell`, `checkin` on an Architect at a shell): starts a fresh one through `architect.start()`.
  - `restart.bring_back` (`coord start` after `coord shutdown` or a reboot): moves the Architect to `exited` ("the system restarted; an Architect is never resumed") and starts a fresh one with the Task `architect.RESTARTED`.
  - `coord rotate architect`: refused, since a Handoff Note is memory beyond the Design Document. The bus never rotated it (`context.ROTATED_BY_BUS`).
- **Slot of one.** `setup.SLOTS` gains `architect`, so `agent.request` takes the `architect` Slot (`lifecycle.CAPACITY` default one). A second Agent ID of role `architect` is refused while one holds it; slot holding falls back to the role, so the live record without a `slot` field counts.
- **New refusal for every Slot.** `agent.request` (a bus op, run in the web server) now refuses an agent that left its Lifecycle while its old Claude still runs in its pane (`<id> still runs in its pane <pane>; end it first`); before, the same ID passed the Slot check and a second Claude could start.
- **Every start through the web server.** `architect.start` goes through `cli.spawn`, then `start_in_pane`, then `herdr.start_agent`, the server op `agent.start`, like every other agent.
- **Refactor.** `cmd_spawn`'s body is now `cli.spawn(effort, name, role, repo, kind, brief, task, worktree, base, for_agent)`, which returns its result (now with `session`) and briefs brief and Task as one message; `cmd_spawn` prints it. Other callers (`harness start`, `maintainer`) are unchanged.
- **Diagram Debt.** `lifecycle.py` is a bus file, so this Landing records a debt and messages the Architect; the diagram needs no change (the Architect section already says this), so the Architect clears it with `diagram_clear`.
- **Docs.** CLAUDE.md (Architect, Lifecycle and setup), GLOSSARY.md (Slot), the overwatch skill.

## The Architect running when this lands

It keeps running; nothing ends or restarts it.

- `coord architect start` while it runs reports `running`, as before.
- Its Session may be a resumed one from before; it ends the usual way (`architect stop`, or p2 and p3 once landed), and the next start is fresh.
- It holds the Slot by its role, so any other Architect start is refused until it ends.

## Live state migration

None. The new `slot` field is written on the Architect's record at its next start; until then holding goes by role.

Dry run on a copy, never the live `tmp/`:

- **How.** `cp $MAIN/tmp/bus/state.json $SCRATCH/copy/bus/state.json`, then `COORD_BUS_DIR=$SCRATCH/copy/bus COORD_AGENT_TOKEN= $MAIN/.venv/bin/python -I $SCRATCH/dry.py <this worktree>/src $SCRATCH/copy/bus/state.json`, which loads the copy and calls this worktree's `lifecycle.holding` for each Slot with the copy's Herdr mirror. It writes nothing. `$SCRATCH` is this Session's scratchpad.
- **Run twice, same results.**
  - `architect`: role `architect`, Lifecycle `running`, pane `w2D:pT` live in the mirror, no `slot` field; it holds the `architect` Slot, and no other agent has role `architect`.
  - `maintenance` held by server-jobs-p5 and architect-meetings-p1, `maintainer` by maintainer, `harness` by none.
  - No Slot holder is out of its Lifecycle with its Claude still running, so the new refusal blocks nothing live today.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect-meetings land architect-meetings-p1`.
2. **Restart the web server so the bus op runs the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down.
3. **Check (Maintainer).**
   1. `mise -C $MAIN run coord -- where architect` still shows Lifecycle `running` in pane `w2D:pT`.
   2. `mise -C $MAIN run coord -- jobs` shows every job `running` or `waiting` as before.
4. **Check the next Architect start is fresh (Overwatcher, its lead, once the running Architect has ended).** `mise run coord -- architect start` prints `"architect": "started"` with a new `session`; a second `architect start` prints `"architect": "running"`.
5. **Tell the Overwatcher and the Architect (Maintainer, through the bus).** Overwatcher: `architect start` always starts fresh now and is refused while one runs; `coord rotate architect` is refused. Architect: the Diagram Debt for this Landing needs no diagram change.

## How it was tested without live state

- `mise run test`: 498 passed after rebasing onto main with server-jobs p5 landed, on a private bus (conftest), with no real Herdr call.
- **tests/test_architect_agent.py.**
  - Start, `running` on a second start, stop, then start again: a fresh Session in a new tab, the old shell pane closed, briefed from `roles/architect.md` alone, the record carrying `slot: architect`.
  - `revive` of an Architect at a shell starts it fresh (`reaped`, `exited`, `setting-up` in its history); a crash still raises an `exited` Failure before the fresh start; `rotate` is refused; an Architect released while its Claude still runs is refused by the bus; a second Agent ID of the role is refused as `the architect slot is full`.
  - `launch.claude_args("architect", resume=...)` raises; other roles still resume.
- **tests/test_restart.py.** After a reboot, `restart.restore` brings the Architect back as a fresh Session (`resume` `None`) in a new pane, briefed, its Lifecycle moved through `exited`.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/architect-meetings-p1, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **State (nobody).** A `slot: architect` field left on the Architect's record is harmless to the old code, which never reads it for the role `architect`.
