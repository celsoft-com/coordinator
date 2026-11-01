# Rollout Plan: architect p1

The Web Page gets a permanent Architect page with its Herdr state, the two-part chip, Status Report, Hold, Decisions, and Activity, before the Architect agent (piece p2) exists.

## What it does to the live system

- **Web Page.** A new sidebar label, Architect, with one entry linking to `#b-a-architect`; its view shows the lead `Architect`, the chip, the Status Report, Hold, open Decisions, Open Failures, agent cards, and Activity, like the Harness page. With no Architect running the chip reads `No agent` (or `No agent: Holding` and so on once the Architect reports).
- **Chip.** Herdr's half is the pane of the Roster member named `architect` (`effort.ARCHITECT_AGENT`, the long design Session with Sean) while Herdr shows it; otherwise the pane of whichever Architect Session on the page's Roster Herdr shows (a fresh Plan review). The reported half comes from the page's own Status Report, Hold, and Decisions, as for every page.
- **Bus state.** The first `/state` request after the web server restarts creates `architect` in the bus (`settings` with `kind: architect`, empty Roster and Decisions, one `created` Journal entry) and the folder `tmp/architect/`, through the same `bus.ensure` the Harness page uses.
- **CLI.** `coord --architect report|hold|decide|note|resolve|journal|link` act on the Architect page (token `architect:`); report and link output now names the right view for every kind of page (`#b-m-<slug>` for a Maintenance Effort, `#b-h-harness`, `#b-a-architect`), where it always said `#b-e-<slug>` before.
- **Answers.** Sean's answer on the Architect page goes straight to the running Architect as `WEB>ARCHITECT: q<N>: ...` (`system.answer_page`, which now also carries the Harness page's `WEB>HARNESS:` answers, unchanged in wording), and the post redirects back to the page it came from.
- **Everything else that lists pages.** `coord doing`, `restart.adopt`, and the bus's pause checks (`holds.effort_settings`) know the Architect page; an agent registered on it reports to the Overwatcher (`identity.lead_of`).
- **Docs.** CLAUDE.md's Web Page entry describes the Architect page.

## Live state migration

Only the additive creation above, idempotent: `bus.ensure` creates `architect` once and every later call is a no-op. No existing key changes.

Dry run on a copy, run twice:

1. Copied only `tmp/bus/state.json` from the main checkout to `<scratchpad>/dryrun/bus/` (no `server.json`, so no call can reach the live server on 8788).
2. Pointed the code at it with `COORD_BUS_DIR=<scratchpad>/dryrun/bus`, unset `COORD_AGENT_ID` and `COORD_AGENT_TOKEN` (otherwise the bus records the caller's `seen`), set `effort.ARCHITECT = <scratchpad>/dryrun/architect`, asserted `bus.DIR` was the copy and had no `server.json`, and called `Effort.architect()` twice from the worktree's `src/`, comparing the state file before and after each call.
3. Run 1 changed only the top-level key `architect` (settings `slug`, `kind: architect`, `created`, `gate_model`, `threshold`; one Journal entry); run 2 changed nothing.

## Bring-up after Landing (run from the main checkout)

The Overwatcher runs the land command; the Maintainer runs every other step, and no agent runs a step named for another.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect land architect-p1`.
2. **Web server and bus (Maintainer).** The page and its answer route run in the web server process: `mise run coord -- web stop` then `mise run coord -- web start`.
3. **Check the page (Maintainer).** `mise run coord -- --architect journal` shows the `created` entry once the page has been read; `mise run coord -- --architect link` prints the `#b-a-architect` URL, whose view shows lead Architect and chip `No agent`; the sidebar lists Architect after Harness.
4. **Check the report link (Maintainer).** `mise run coord -- --maintenance architect report set --state working --summary "architect p1 landed; p2 next." --short "p1 landed"` prints a link ending `#b-m-architect`.
5. **Running agents (nobody).** Landing tells each running agent to re-read CLAUDE.md; no agent needs a restart, since no hook, brief, or launch flag changed.

## How it was tested without live state

- `mise run test` (412 passed): every test runs on a private bus with Herdr faked (`tests/conftest.py`, which now also isolates `tmp/architect`).
- `tests/test_architect_page.py`: the page is there before the Architect runs (sidebar order, `#b-a-architect`, `No agent`); with the long Session and a review Session both live the chip is the long Session's state, and with only a review Session it is that one's; a report, a Hold, and an open Decision each set the reported half (`Idle: Drafting design`, `Idle: Holding`, `Idle: Waiting on Sean`); the view and Your next step show the Decision with the `architect:` token and the labeled report and Hold; Sean's answer reaches the `architect` member as `WEB>ARCHITECT:` with `--architect resolve`, and says no Architect is running when none is; the token, `lead_of`, `Effort.every()`, and the pause check all know the page.
- `tests/test_harness.py`, `tests/test_web.py`, and `tests/test_page.py` still pass, with the expected block and sidebar counts raised by one for the new page; `tests/test_phone_width.py` lays the page out at 390px in Chrome with the new page in it.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** From the main checkout: `git revert --no-edit $(git log --format=%H --grep 'Plan architect, piece p1')` (both commits of this piece, newest first), then `mise run test` and `git push`.
2. **Server (Maintainer).** `mise run coord -- web stop` then `mise run coord -- web start`.
3. **State (Maintainer).** `rm -rf tmp/architect`. The `architect` key left in the bus is read by nothing once the code is reverted, so it stays harmlessly; the rollout of piece p2 or a later one reuses it.
