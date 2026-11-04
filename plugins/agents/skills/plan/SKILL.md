---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan the user approves before it is built, written as a lesson sized to the work's effort and risk, from a gist and a few lines to a full design, with a live, clickable mockup of any UI it changes, built from the repo's real UI code. Plans are written as data, plan.json, and published to a Claude artifact whose renderer this skill owns, where the user comments on any line."
---

# Plan

Every piece of work that changes something starts with a plan, and the user approves it before
anything is built. Never skip it, never pad it.

## A plan is a lesson

A plan raises the user's understanding one step at a time, and each step is a correct picture at its
depth, so they can stop the moment they have enough to approve. It is not a form with sections to fill.

1. **Start from what they know:** the first step is the current behavior or the pain, in their words.
2. **One new idea per step:** each step uses only ideas taught above it.
3. **Teach a term where it is first needed:** say what it means in the line that first uses it,
   never in a glossary up front.
4. **True at every depth:** every stopping point (the gist, a summary, a section) is complete and
   correct on its own, never a teaser for what follows.
5. **Depth follows need:** stop when the user has enough to approve; anything deeper is folded.
6. **Plain words:** one sentence per line, no dashes, nothing that is not the answer, and the
   user's own style rules wherever they have some.

## Size is a budget

Pick the size by effort and risk, whichever is higher, and say it in `status` so the user can ask for
more or less. Risk raises the size even when the effort is small: a contract, a stored format, a
shared schema, security, anything that deletes or publishes, or anything hard to undo.

1. **Small:** a few files, nothing shared, easy to undo. A gist and one or two short sections; one
   screen, usually no journey.
2. **Medium:** a feature or fix across a few layers. Add the choices the user would push back on, and a
   journey only when the work moves between places or branches.
3. **Large:** new concepts, many layers, or work other parts depend on. Add the journey, then its
   edge cases as a deeper step of their own. Work too big to settle in one plan splits into phases,
   each its own plan.

A section is there because this reader needs that step; leave out any that would restate another
or say nothing new.

## The shape it usually takes

These are steps a lesson often needs, not a required order. Name sections for what they teach,
such as "What happens today" or "The idea", not by a fixed label.

1. **Gist:** one to three sentences under the title, the whole plan at its shallowest. If the user
   reads nothing else, they know what they are approving.
2. **What happens today:** the current behavior or pain, each line saying what it costs, breaks,
   or risks.
3. **The change:** what the user will get, introducing each new idea where it is first needed.
4. **The choices:** Decisions, for medium and large work.
5. **What can go wrong:** for large work, the edge cases.
6. **Questions:** what only the user can decide.

## Tools earn their place

The journey, mockups, screenshots, nesting, and term rows are teaching aids: use one when it shows what
prose cannot, never because the size allows it.

1. **Journey:** when the work moves between places (Web Page, an agent's session, GitHub) or
   branches; a change in one place, or a short sequence, reads better as labelled lines, one per
   step.
2. **Mockups and screenshots:** whenever the work changes something a person sees (see Mockups).
3. **Nesting:** when a line has parts, options, or cases.
4. **Term rows:** when several new ideas are best taught side by side; still teach each in the
   step that first needs it.

## Check before publishing

Read the plan top down, as the user will, and at each layer (the gist, each summary, each section) ask:

1. **Stop here:** would I understand the change correctly if I read no further?
2. **Taught yet:** does anything lean on a term or idea not yet taught above it?
3. **Earned:** does every section, tool, and line teach something the reader still needs?

Fix what fails, then publish.

## The page

A plan is a Claude artifact made of two files:

1. **`index.html`:** this skill's `assets/index.html`, the renderer. Change it only here.
2. **`plan.json`:** the plan, which you write and rewrite.

```json
{
  "title": "Agent approval gates",
  "eyebrow": "seanodell/coordinator#agent-approval-gates",
  "status": "Small. Waiting for your approval",
  "gist": "Gated agents stop and ask you before they build or land, on a prompt in their own session.",
  "marks": {
    "in": { "icon": "check", "color": "ok", "label": "In scope" }
  },
  "sections": [
    {
      "title": "What happens today",
      "summary": "The lines below as one true sentence: what a reader knows if they stop here.",
      "lines": [
        { "label": "Plan", "text": "The agent builds as soon as it reads its task, so a wrong approach costs a whole build.", "lines": [] },
        { "mark": "in", "text": "A plain line, led by its mark's icon, or a bullet without one." }
      ]
    },
    { "title": "Choices", "summary": "...", "fold": true, "lines": [] }
  ]
}
```

1. **Gist:** `gist` is a string or a list of up to three strings, drawn large under the title.
2. **Fold:** `fold: true` on a section shows its heading and summary, with its lines and journey
   behind a toggle; `more` replaces the toggle's text. Fold what the user can approve without.
3. **Summaries:** every section has a `summary`, one sentence saying what its lines add up to,
   true on its own. Whenever a line changes, rewrite its summary to match.
4. **Text:** plain text, plus `` `code` `` and `**bold**`.
5. **Nesting:** a line's own `lines` show one step further in with a rule down their left.
6. **Marks:** a line may name a `mark`, drawn as a colored icon before its text, such as in scope,
   out of scope, or a constraint, instead of words like "In:". Define every mark in `marks`: an
   `icon` (`check`, `x`, `shield`, `alert`, `question`, `dot`, `arrow`, `link`, `file`, `layers`,
   `plus`, `sparkle`, `book`, `pencil`), a `color` (`ok`, `bad`, `warn`, `info`, `muted`), and a
   `label`; the section shows their legend. Mark every line of a section or none.
7. **Labels:** a short bold `label` (one to three words, sentence case) where it helps a line scan,
   such as choices and questions; the text says the rest without restating it.
8. **Terms:** a line with `term` shows as three columns, its mark, the term, and its meaning, in
   title case (`Closing Issue`, `Message [Type]`). Mark terms `new`, `changed`, or `existing` when
   that helps: `sparkle`/`info`, `pencil`/`warn`, `book`/`muted`.
9. **Files:** a plan says what the user gets, never which files change; a line with `files` (paths
   beside `text`) is for the rare plan where a file is the point. Once they approve, say in chat in
   a few lines which layers and files you expect to touch, then build.
10. **Header:** `status` is one line saying the size and what the user is asked to do. Mark the
    section of questions they must answer with `"ask": true`; the header adds its count and a link.

## Decisions

Only the choices a reviewer would approve or push back on: how the work is done where it could
reasonably be done another way, and the rules its parts rely on each other to keep. Never restate
the change. Each line has a `label`, `text` the choice in one sentence, `why` its reason, and
`not` the main alternative it rules out.

## Journey

A section's `journey` draws a swimlane: one lane per place the user moves between, steps running down
in order, each a card in its place's lane.

```json
"journey": {
  "places": [{ "id": "web", "name": "Web Page", "icon": "globe" }],
  "steps": [{
    "id": "plan", "title": "Plan", "place": "session", "who": "Agent",
    "via": "the agent reads, then",
    "does": "Stops on an approval prompt with its approach.",
    "sees": "Approve, Change, or type a reply.",
    "edges": [{ "title": "Free agent", "text": "Skips this prompt.", "rejoin": "build" }]
  }]
}
```

1. **Main line:** the steps are the path that usually happens; a step headline is a verb.
2. **Places:** two to four lanes; icons `globe`, `phone`, `terminal`, `chat`, or any mark icon.
3. **Cards:** `who` acts, `does` is one plain sentence, `sees` is what the user sees; no internals.
4. **Hops:** `via` labels the move into a step, most of all when the place changes.
5. **Branches:** an edge folds under the step it leaves from, with `rejoin` naming the step it
   returns to, or `null` when it ends there.
6. **Edge cases for large work:** a deeper, folded section after the journey covers what can go
   wrong: failure, retry, concurrency, permission, restart, and partial state, each with what the user
   sees and how it recovers. There is no cap; leave out only what cannot happen.

## Mockups

Any plan whose work changes something a person sees shows the change as a live mockup: the repo's
real UI, run on mock data, built into one HTML file the plan page frames, so the user clicks through
what they approve instead of reading about it.

1. **Real code:** build the mockup from the repo's own UI, edited in the worktree to show the
   change, or written with the design system's kit where the UI does not exist yet. Write it as
   real, reusable code: iterating during the plan is cheap, and that code becomes the build.
   Keep the edits in a commit on a side branch (`<track>-mockup`) so the build starts from them;
   the plan's branch stays untouched until the user approves.
2. **Mock at the network:** answer the page's requests (its `fetch` calls, a socket) from mock
   data, never by changing a component to take it. Actions need no answers by default, since the
   flow can be assumed; answer one only when the plan is about the response itself, such as a
   validation message or a specific behavior.
3. **One per starting page:** a mockup covers a change and everything reached from it by
   clicking, such as a new button's dialog or the page it opens. Make a second mockup only for a
   change that starts on a different page, so the same page never shows twice.
4. **One file:** inline the built page's scripts and styles with this skill's
   `scripts/inline <page.html> <out.html>`, and save it under `mockups/` beside `plan.json`.
5. **Each repo's recipe:** look at how the repo's UI is built and take the cheapest way that
   fits, then write the recipe in the repo's `CLAUDE.md` so the next plan follows it:
   1. **Bundled app** (Svelte, React, Vue on Vite or similar): build the app's real entry with a
      small stub that answers its requests from a JSON file, then inline the build. The
      coordinator's is `pnpm exec tsx mockups/build.ts <out.html>` (see its `CLAUDE.md`).
   2. **Server pages:** render the real template on mock data, save the page, and inline it;
      clicks do what its own scripts do.
   3. **Not practical** (a terminal, a native app, UI that cannot draw without a live service):
      use screenshots of the proposed screen instead (see Screenshots).
6. **Where:** on the line of the step that teaches the change, its `mockups` a list of
   `{ "src": "mockups/<name>.html", "kind": "after", "caption", "width": "phone" | "desktop" }`.
   `src` may carry the page's own route (`mockups/page.html#i=...`) to open on the changed screen;
   `width` is where it starts. Each is drawn in a frame with Phone (390px), Desktop (1280px,
   scaled to the column), and Full size, and is commentable on its own.

## Screenshots

A plan shows only what is proposed, never the screen as it is now: the user knows their own app. A
screenshot is the fallback for a change where no live mockup is practical.

1. **What:** the changed screen as proposed: a static copy using the app's own stylesheet, or the
   real page edited in place and undone before building.
2. **Widths:** phone and desktop where the layout differs.
3. **Taking them:** Playwright in Chrome, or whatever the repo already drives its page with; save
   each as a PNG under `screens/` beside `plan.json`.
4. **Where:** on the line of the step that teaches the change, its `screens` a list of
   `{ "src": "screens/<name>.png", "kind": "after", "caption" }`, each tappable full size and
   commentable on its own.

## Comments

Comments are the artifact's own threads; the page builds no comment UI of its own. In comment mode a tap on any line comments on it. The page anchors threads itself
(`customAnchors`): a labelled line to `line:<section>/<label>`, so it survives reordering; a
journey step to `step:<id>`; a screenshot to `screen:<src>`; a mockup to `mockup:<src>`; any other line by its place on the
page. Going to a thread on a folded line opens its fold. A thread whose line is gone is left
unplaced, in the shell's comment list.

## Publish

1. **Stage:** run this skill's `scripts/stage <out-dir>`, with `<out-dir>` a folder for this plan
   in the session's scratch directory. It prints the `PAGE` and `PLAN` paths.
2. **Write** the plan into `plan.json`, then run Check before publishing.
3. **Publish** with the Artifact tool: `file_path` the `PAGE` path, `files`
   `{"plan.json": "<PLAN path>"}` plus each screenshot as `"screens/<name>.png": "<its path>"`
   and each mockup as `"mockups/<name>.html": "<its path>"`,
   and on the first publish only `capabilities` `{"comments": {"customAnchors": true}}` and
   `icon` `checklist`.
4. **Link:** give the user the link, and say Done, tell Claude sends the comments to you.
5. **Attach:** record the plan on the issue the work is tracked by, approved or not. On the bus,
   send `issue_plan` (issue, link, name) as soon as you first publish it, naming its part of the
   work (`Phase 2: the page`), and again with `approved: true` the moment the user approves it in your
   session; a plan republished at the same link keeps its record. The bus is the record of
   approval: the user may also approve on their page, which records it and messages you, so check
   `issues` to know a plan is approved. Elsewhere, comment the link on the repo's
   issue tracker. A cleared or new session then finds the plan from the issue.
6. **Another plan:** an issue keeps as many plans as the work needs. A new plan, such as the next
   phase, gets its own artifact (stage a fresh folder and publish without `url`), so its link is
   new and its approval its own; republishing at an old link only revises that plan.

## Without artifacts

When the Artifact tool is missing (an account without claude.ai artifacts), write the same plan as
`PLAN.md` at the worktree's root, a heading per section and its summary as the first line under it,
commit nothing of it, note its path on the issue with `issue_comment` (`issue_plan` takes only a
link), and ask for approval naming the file. Comments come back in chat; work them in and ask again.

## Reading comments

When woken by a thread sent to Claude, or told in chat, read the threads with `ArtifactComments`;
each thread's anchor names its line. Work each into `plan.json`, republish, reply in each thread
with one line on what changed, and resolve it.

## Later sessions

After `/clear`, a resume, or a new agent on the slot, find the plan on the issue: `issues` shows
each issue's `plans`, each with its name, link, and whether the user approved it. Read the artifact with
`action: "read"`, fetch `plan.json` with `path: "plan.json"`, stage into a fresh folder, put the
fetched `plan.json` there, and publish with the artifact's `url`.
