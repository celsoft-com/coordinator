# Rollout Plan: bus-repair, committer

## What it does to the live system

- New server op `main.change` ([committer.py](../src/coordinator/committer.py)): every change to the live main checkout (`land`, `architect save`, setting DESIGN.md edits aside) runs through it, one at a time, and nothing else moves main.
- The op runs each change in a process of its own (`python -m coordinator.committer`, new session, `COORD_COMMITTER` set to the server's pid, which the process checks is its parent), so a web restart mid-Landing never stops it halfway.
- Only that process takes `mainlock.hold`; a test fails if any other module does.
- With the web server down, `land` and `architect save` are refused (`the web server is down`); before, both worked without it. A Landing can no longer repair a server that will not start: the Maintainer reverts by hand in that case (Rollback).
- `architect save` now pushes inside the committer, under main's lock, instead of after it.
- A Landing that meets unsaved DESIGN.md edits while no Architect is in its Lifecycle or running in a pane sets them aside first (`tmp/architect/set-aside/<stamp>.diff`, `design-set-aside` in the Architect page's Journal) and lands; with an Architect running it is refused as before.
- New Overwatcher MCP tool `architect_orphans`: sets such edits aside, or with `message` commits and pushes them as the Architect's; refused while an Architect runs.
- `committer.py` joins `routing.BUS_FILES`, so this Landing records Diagram Debt.
- No bus state changes shape; no state migrates.

## Guards kept from the old paths

- Land: every check in `system.landing` is unchanged (linked worktree, `unclean`, dirty live checkout, `since`, approved head, rebase, tests, moved-while-testing), now run inside the committer's process with the root passed in.
- Land's 30-second wait for a save holding main, and the save's 600-second wait for a Landing, are kept as `committer.CHANGES` waits, each refused naming the holder.
- Save: main checkout only, refused with nothing to save, commits DESIGN.md alone (`--only`), logs `design-saved`, clears Diagram Debt.
- Land stays untimed: the op has no client timeout (`timeout=None`), matching `actions.UNTIMED`.

## State migration

- None. `tmp/main.lock` is the same file. A Landing running when this lands holds it, and the new path waits on it.

## Bring-up after Landing

- Overwatcher: `land` with `effort maintenance:bus-repair`, `agent bus-repair-committer`, `head` as approved. This land runs on the old code path (the CLI process holds the lock itself); the next land uses the committer.
- Overwatcher: `run_list` with `live` true; wait until no run is running, since a web restart marks a running run `lost`.
- Overwatcher: `mise run coord -- web restart` in its pane, so the server loads `main.change` and `architect_orphans`; the restart sends every open Session `notifications/tools/list_changed`.
- Maintainer: check main is clean and the lock is free: `git -C <main checkout> status --porcelain` empty, `cat <main checkout>/tmp/main.lock` empty.
- Maintainer: check the tool reached an open Session: `architect_orphans` is in the Overwatcher's tool list (ask the Overwatcher to confirm); unchecked from a worker Session.
- Maintainer: check the path end to end on the next real land: its result comes back, and `ps -o pid,ppid,command | grep coordinator.committer` shows the change process while it runs (unchecked until then).
- Architect (queue run on the Diagram Debt this Landing records): mark gap 13 built in DESIGN.md and save; the save itself is the first live `design-save` through the committer.
- Overwatcher: re-read CLAUDE.md (Landing's `files` notice says so).

## Tested without live state

- `tests/test_committer.py`: a real child process saves DESIGN.md and sets edits aside on a temporary repo; a held lock refuses it naming the holder; the module refuses to run unless its parent is the server; with no server (`bus._bus` None, sandbox bus) `committer.change` raises `ServerDown` and main is untouched; an unknown kind is refused; only `committer.py` calls `mainlock.hold`; `architect_orphans` is refused for others, refused while an Architect runs, sets aside, and saves.
- `tests/test_land.py` and `tests/test_architect_agent.py` run every land in-process through the op (conftest's `committer_in_process`): a save during a land's tests waits and is refused naming the Landing; a land waits for a held save and is refused naming it; a land with edits a running Architect owns is refused; one with orphaned edits sets them aside, logs it, and lands.
- `tests/test_architect_meeting.py`: an interrupted review's edits are set aside through the committer and logged.
- `mise run test` passes on the branch rebased onto local main.

## Rollback

- Maintainer: `git -C <main checkout> revert <code commit> <docs commit>` and commit; with the server up, have the Overwatcher land the revert as usual. With the server down, the revert lands by hand: Maintainer runs `git -C <main checkout> merge --ff-only <revert branch>` then `mise run coord -- install` from the main checkout.
- Overwatcher: `mise run coord -- web restart`.
- State: nothing to restore; any set-aside diffs stay in `tmp/architect/set-aside/` and are re-applied with `git -C <main checkout> apply <diff>` if wanted.
