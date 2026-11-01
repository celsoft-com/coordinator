# Rollout Plan: architect-meetings, piece p5

Meeting button: the Architect page's card has Start meeting; while a Plan review runs it offers to interrupt it, and the review waits in the Architect Queue again.

## What it does to the live system

- **Web Page.** The Architect card shows a button by mode, from `architect.queue`:
  - Off: Start meeting.
  - Reviewing: Interrupt the review and start a meeting (hidden `interrupt=1`).
  - Starting a meeting, or In a meeting: no button, and the text says to open `architect` in the Claude app.
- **New route `POST /architect/meeting`** in [web.py](../src/coordinator/web.py): paired cookie, CSRF token, and Origin, like `/model`; it calls `architect.meet` and redirects to `#b-a-architect`; a refusal (Sean's pause) answers 409 with why.
- **New bus ops** in [architect_queue.py](../src/coordinator/architect_queue.py), both refused to any agent, so only the web server (Sean) may call them:
  - `architect.meeting`: `on`, `starting`, `review` (an offer, nothing changes), or `start`; with interrupt, the running review is put back to `waiting` and a `meeting` stamp is set on `architect_queue`.
  - `architect.met`: clears the stamp.
- **The queue waits for a meeting on its way.** `architect.next` takes nothing while the `meeting` stamp is under `MEETING_SECONDS` (5 minutes), so the freed Slot is not taken by the review just put back. A stamp left by a server that died mid-start frees itself after 5 minutes.
- **`architect.meet` and `architect.convene`** ([architect.py](../src/coordinator/architect.py)), in a background thread of the web server:
  1. An interrupted review's Session is ended through `ending.end` (Escape first, then `/exit`, then SIGTERM), its Lifecycle moved to `stopped` with "interrupted for a meeting with Sean".
  2. Unsaved DESIGN.md edits are set aside: the diff goes to `tmp/architect/set-aside/<stamp>.diff`, and DESIGN.md is reset to HEAD. This is how the Architect's constraint (msg 307) holds in code: a meeting always starts clean, and no edit is lost or committed half done. The meeting's Task names the file so the Architect goes over it with Sean.
  3. A fresh Architect starts through `architect.start(task=...)`, which goes through the web server's `agent.start` like every other start (Soft Limit, Slot).
  4. The Architect page Journal logs `review-interrupted`, `meeting-started`, or `meeting-failed` with the error; `architect.met` always runs last.
- **p4 note (a): a Planner's messages wait with its review.** `send` tags a Planner's message to the Architect with its review id (`review`). While that review is `waiting`, the waker does not wake for it and `inbox` does not return or mark it read (`architect_queue.waits`), so a meeting Architect never reads it and the review finds it new. Putting a review back (interrupt) marks its messages unread again.
- **p4 note (b): a Planner reaches the queue with no Architect record.** `send` to `architect` uses a stand-in record (`architect_queue.standin`) when the bus has none, so the review queues and the message waits in the Inbox.
- **Diagram Debt.** `routing.py`, `wake.py`, and `architect_queue.py` are bus files, so this Landing records a debt and messages the Architect; the debt is itself queued work.
- **Docs.** CLAUDE.md: the Architect Queue bullet and a new Meeting button bullet.

## Live state migration

None. The `meeting` stamp and `review` tags are written only by the new code; messages already in the Architect's Inbox have no tag and behave as before.

Dry run on a copy, never the live `tmp/` (Maintenance Agent, done):

- **How.** `cp $MAIN/tmp/bus/state.json $SCRATCH/copy/bus/state.json`, then `COORD_BUS_DIR=$SCRATCH/copy/bus COORD_AGENT_TOKEN= $MAIN/.venv/bin/python -I $SCRATCH/scripts/dry.py <this worktree>/src $SCRATCH/copy/bus/state.json`, which loads the copy as a dict and calls this worktree's `architect_queue._queue`, `waits`, `wake.unread`, and `_meeting` (no interrupt) on it in memory, saving nothing. `$SCRATCH` is this Session's scratchpad.
- **Run twice, same results.** `mode: meeting` (an Architect runs), nothing waiting, no tagged or held messages, no unread for the Architect, and `architect.meeting` answers `on`, so the button would not show.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect-meetings land architect-meetings-p5`.
2. **Restart the web server so the new route and ops run (Maintainer; no bus MCP tool restarts the server, so this stays on the CLI, as in bus-repair p4).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down. No bus MCP tool changed, so no Session needs new tools.
3. **Check the page (Maintainer).** `mcp__bus__link` gives the page's URL; open `#b-a-architect`:
   1. With an Architect in a meeting, the card says In a meeting and shows no button.
   2. With none running, it shows Start meeting.
   3. With a review running, it shows Interrupt the review and start a meeting.
4. **Check a press (Sean, from the page; unchecked from a Session, since only a paired browser posts with Sean's cookie).** Press Start meeting with no Architect running. Within seconds the card says Starting, then In a meeting, the Journal logs `meeting-started`, and `architect` shows in the Claude app. `mcp__bus__where` (Maintainer) shows `architect` with a new Session.
5. **Check DESIGN.md (Maintainer).** `git -C $MAIN status --porcelain -- DESIGN.md` prints nothing after a meeting starts. `ls $MAIN/tmp/architect/set-aside/` lists a diff only if edits were set aside.
6. **Tell the Overwatcher (Maintainer, through the bus).** Sean can start a meeting from the Architect page; an interrupted review waits in the queue again, and set-aside DESIGN.md edits are in `tmp/architect/set-aside/`.

## How it was tested without live state

- `mise run test`: 529 passed after rebasing onto main, on a private bus (conftest), with no real Herdr call or signal. tests/test_phone_width.py passes at 390px with the button on the Architect card.
- **tests/test_architect_meeting.py.**
  - A Planner's messages are not returned or woken for during a meeting, and are once its review runs.
  - A Planner queues a review before the bus has any Architect record.
  - A meeting starts when the Slot is free; a second press and the queue both wait while it starts; once on, the op answers `on`.
  - A press during a review is an offer; with interrupt the review waits again and its messages are unread and held.
  - Agents may not call the ops; a paused system refuses a meeting.
  - `architect.meet` with interrupt ends the review through `ending.end` with Escape, sets aside unsaved DESIGN.md edits in a temp git repo, and starts a meeting whose Task names the file; a failed start is logged and frees the queue.
  - The card shows Start meeting, the interrupt offer, or no button while a meeting is on; the POST route needs the CSRF token, redirects to the Architect page, and answers 409 on a refusal.
- tests/test_architect_queue.py: a Planner's messages now carry their review id.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/architect-meetings-p5, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **State (Maintainer, only if a stamp was left behind).** The old code never reads `architect_queue.meeting` or a message's `review` tag, so nothing needs removing. Messages held during a meeting become visible at once under the old code, as before p5. Set-aside diffs in `tmp/architect/set-aside/` stay for the Architect to apply by hand.
