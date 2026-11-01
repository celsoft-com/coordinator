# Rollout Plan: architect-meetings, piece p2

Architect ends itself: once its work is saved, the Architect asks Sean to end, and ends itself on ok, bye, or done, logged on its Lifecycle.

## What it does to the live system

- **New bus MCP tool `architect_end` (arg `why`).** `architect.end(caller, why)` in [architect.py](../src/coordinator/architect.py), run by the web server outside the bus lock as the agent its token names.
  - **Who.** The Architect itself, the Overwatcher, or Sean and the system (no identity); anyone else is refused.
  - **Refused while unsaved.** `git status --porcelain -- DESIGN.md` in the main checkout not empty refuses it, naming `architect save`.
  - **Refused when not running.** The Architect's bus record must be `starting` or `running` with a pane.
  - **Ends through `ending.end`, never a copy.** A background thread waits while Herdr shows the Architect's pane `working` (its turn, including the tool call itself), at most `architect.TURN_SECONDS` (120), then calls `ending.end(pane, "architect", "stopped", why)`: `/exit`, SIGTERM fallback, Lifecycle `stopping` then `stopped` with `ended itself: <why>` (or `ended by <id>: <why>`).
  - **Journal.** `ended` (with `why` and `how`) on the Architect page, or `end-failed` with the error when the Session outlived SIGTERM.
- **Bus server registry.** `busserver.LOCAL = {**repair.TOOLS, **architect.TOOLS}` replaces the direct uses of `repair.TOOLS`: `tools/list` lists both, `tools/call` runs either outside the lock. Repair tools behave exactly as before; `coord repair` is unchanged.
- **Brief.** [roles/architect.md](../roles/architect.md) rule 18: once saved, ask Sean; on ok, bye, or done, call `mcp__bus__architect_end`, then end the turn.
- **Diagram Debt.** `busserver.py` is a bus file, so this Landing records a debt and messages the Architect; whether the diagram shows the new tool is the Architect's call (`architect save` or `diagram_clear`).
- **Docs.** CLAUDE.md, Architect bullet.

## Guards kept

No job moved. `architect stop` (the Overwatcher's) is unchanged and still ends the Architect without the unsaved check, through the same `ending.end`.

## Live state migration

None: no state shape changes. Read-only check of what the tool reads, from the main checkout: `git -C $MAIN status --porcelain -- DESIGN.md` printed nothing, so a call today would not be refused as unsaved.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect-meetings land architect-meetings-p2`.
2. **Restart the web server so it serves the new tool (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down.
3. **Check the tool is served (Maintainer).** Its own Session's tool list is fixed at its start, so check through the server: `curl -s -X POST -H 'Host: 127.0.0.1:8788' -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' http://127.0.0.1:8788/mcp` lists `architect_end` beside `agents_check` (unchecked: run from a worktree Session only against the sandbox in tests).
4. **Give the Architect the tool (Overwatcher, its lead).** A running Session gets a new MCP tool only at a fresh start. When the Architect is not in a meeting with Sean (its page shows no Sean message waiting and Herdr shows it idle or done), run `mise run coord -- architect stop`, then `mise run coord -- architect start`; the fresh Session reads rule 18. If Sean is meeting it, wait for the meeting to end.
5. **Check (Overwatcher).** `mcp__bus__where` shows `architect` `running` in its new pane; after its next meeting ends with Sean's ok, the Architect's history ends `stopping`, `stopped` with `ended itself: ...`, and the Architect page's Journal shows `ended`.

## How it was tested without live state

- `mise run test`: 500 passed, on a private bus (conftest), with no real Herdr call and no real signal.
- **tests/test_architect_agent.py.**
  - Refused when no Architect runs, for a caller that is neither the Architect nor the Overwatcher, and while DESIGN.md (in a temp git repo) has unsaved edits, naming `architect save`.
  - Saved: the call returns at once with `ended itself: Sean said bye`; the background step waits while Herdr shows `working`, calls `ending.exit_session` only once the pane is `idle`, and the record ends `stopping`, `stopped` with that why, and the Journal `ended` with `how: exited`.
  - The tool is registered in `busserver.LOCAL` with `why` required; the brief names `mcp__bus__architect_end`.
- **tests/test_repair.py** still lists and runs the repair tools through the server's MCP endpoint.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/architect-meetings-p2, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **Architect (Overwatcher).** Its rule 18 goes with the revert; `mise run coord -- architect stop` then `architect start` when it is not in a meeting, so it no longer expects the tool.
4. **State (nobody).** Nothing to undo: an Architect `stopped` by the tool is the same state `architect stop` leaves.
