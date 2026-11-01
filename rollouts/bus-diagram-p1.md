# Rollout Plan: bus-diagram, pieces p1 and p2

Plan bus-diagram: a landed bus change tells the Architect and shows the diagram as behind on its page until cleared (p1); the Architect's brief states when to redraw (p2).

## What it does to the live system

- **The bus files are one entry.** `routing.BUS_FILES` is the one list of files whose change is a bus change (bus state, ops, routing, MCP tools, server jobs, and every module that registers a bus op, which a test keeps true), used as one entry in `routing.FILE_RULES`, routed to the Overwatcher, Coordinators, and the Architect. A `FILE_RULES` pattern may now be a tuple of globs (`routing.matches`). Other `src/` files route as before.
- **Debt on the bus.** New [diagram.py](../src/coordinator/diagram.py). A `files` publish (every Landing) that touches any bus file records `diagram_debt` entry `d<N>` (`at`, `commits`, the bus `files`) and delivers the Architect (Agent ID `architect`) a `files` message naming the commits, even when it is stopped, exited, or never registered: the message waits in its Inbox. Ops `diagram.debt` (open entries) and `diagram.clear` (one by id, or all; the Architect, the Overwatcher, or the system), both also MCP tools (`mcp__bus__diagram_debt`, `mcp__bus__diagram_clear`). Cleared entries beyond 50 drop. The future queue of Architect work (Plan architect-meetings p4) can read `diagram_debt` as is.
- **`architect save` clears all open debt** and reports `debt_cleared`.
- **Architect page.** A "Diagram behind (N)" card names each open landing (time and commits). The chip is unchanged.
- **Watcher line.** "Restart your Watcher now" in a landing message now goes only to roles that run a Watcher (Overwatcher, Coordinators).
- **Brief (p2).** roles/architect.md rule 8: not-built marks at Plan approval are optional; after a bus change lands, DESIGN.md and its Mermaid diagram must show it as built; how to clear debt. Later rules renumbered.
- **Docs.** CLAUDE.md (Architect bullet), GLOSSARY.md (Diagram Debt).

## Live state migration

None needed. The new bus keys `diagram_debt` and `diagram_debt_ids` are created by the first bus-file landing after the web server restarts; old code never reads them.

Dry run on a copy, never the live `tmp/`: I copied `$MAIN/tmp/bus` to `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-bus-diagram-p1-seanodell-coordinator/f4174c6c-210e-4cd9-baa7-4234d7b90aed/scratchpad/copy/bus`, deleted the copy's `server.json` and `lock` so no call reached the live server, and ran this worktree's `src` with `python3 -I`, `sys.path` set to `src`, `COORD_BUS_DIR=<copy>/bus`, and an empty `COORD_AGENT_TOKEN`; the script asserted `bus.DIR` was the copy. Each run published a landing of `routing.py`, `diagram.py`, `web.py`, and `roles/architect.md`, read the debt and the Architect's Inbox, then cleared it. Run twice:

- Run 1: no `diagram_debt` before; routed to `overwatch` and `architect` (the live Architect is `running`); debt `d1` with only the two bus files; the Architect's message re-read line plus `Bus change landed (d1): db72aff ...`; clear returned `["d1"]`, then no open debt.
- Run 2: the existing state loaded; debt `d2`, cleared the same way; state held `diagram_debt_ids` 2 and both entries cleared.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-diagram land bus-diagram-p1`. The live server still runs the old routing at this moment, so this landing itself records no debt; the Architect gets its usual re-read of roles/architect.md, CLAUDE.md, and GLOSSARY.md.
2. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`.
3. **Give the Architect the new MCP tools (Overwatcher).** Claude Code lists a server's tools when it connects, so the running Architect lacks `diagram_debt` and `diagram_clear` until its Session restarts. Once the Architect page shows it idle with its Inbox read: `mise run coord -- architect stop`, then `mise run coord -- architect start`, which resumes its Session with its flags. Until then `architect save` still clears debt.
4. **Check (Maintainer).**
   1. `curl -s -X POST -H 'Host: 127.0.0.1:8788' -H 'Content-Type: application/json' -d '{"method":"tools/list","id":1,"jsonrpc":"2.0"}' http://127.0.0.1:8788/mcp | grep -o 'diagram\.[a-z]*'` prints `diagram.debt` and `diagram.clear`.
   2. The Architect page shows no "Diagram behind" card and its chip as before.
   3. The next landing that changes a bus file: the Architect page shows "Diagram behind (1)" naming its commits, and the Architect's Inbox holds `Bus change landed (d1): ...`.
5. **Tell the Architect (Maintainer).** Through `mcp__bus__send` to `architect`: Diagram Debt is live (rule 8 of its brief); gaps 1 to 3 and this Plan landed before it, so no debt names them, and the Plan's own problem (DESIGN.md still marks gaps 1 to 3 not built) is its to fix with `architect save`.

## How it was tested without live state

- `mise run test`: 501 passed, after rebasing onto main, on the private test bus.
- **tests/test_diagram.py:** the bus is exactly one `FILE_RULES` entry and holds every module that registers a bus op or server op; a bus landing tells a running Architect naming the commits, with no Watcher line, while the Overwatcher still gets its Watcher line; a landing with no bus file owes nothing; a stopped or never-registered Architect still gets the message in its Inbox and the debt stays; the Architect clears one landing by id with a note, others are refused, a cleared id is refused; `architect save` clears all open debt; the Architect page shows "Diagram behind" naming the landing, off the chip, gone once cleared; the brief states both rules.
- **tests/test_architect_agent.py:** unchanged and passing (`src/coordinator/cli.py` still does not reach the Architect).

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit 25bd597 db05ac9` (the landed shas of `maint/bus-diagram-p1` if a rebase at Landing changed them, newest first), then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **Architect (Overwatcher).** `mise run coord -- architect stop`, then `mise run coord -- architect start`, so its tool list drops the two tools.
4. **State (nobody).** Old code ignores `diagram_debt` and `diagram_debt_ids`; they may stay.
