---
name: plan-page
description: "How to make a plan page, the page the plan skill requires (a document of its issue on the coordinator's bus, else a Claude artifact): a plan written as a lesson sized to the work's effort and risk, from a gist and a few lines to a full design, with a live, clickable mockup of any UI it changes, built from the repo's real UI code. Plans are written as data, plan.json, and published with this skill's renderer. Read it with the plan skill whenever you publish a plan."
---

# Plan page

The `plan` skill says every change gets a plan the user approves, published as a page: on the
coordinator's bus, one of its issue's documents; elsewhere, a Claude artifact. This skill is how that
page is made: what a good plan says, and the page that shows it.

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

A plan is a page made of two files, published as a document (or an artifact):

1. **`index.html`:** this skill's `assets/index.html`, the renderer. Change it only here.
2. **`plan.json`:** the plan, which you write and rewrite.

```json
{
  "title": "Agent approval gates",
  "eyebrow": "acme/api#agent-approval-gates",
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
      small stub that answers its requests from a JSON file, then inline the build, such as a
      repo task `mockups/build <out.html>` that the repo's `CLAUDE.md` names.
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

A document has no comment threads yet; the user comments in chat or on the issue. In an artifact,
comments are the artifact's own threads; the page builds no comment UI of its own. In comment mode a tap on any line comments on it. The page anchors threads itself
(`customAnchors`): a labelled line to `line:<section>/<label>`, so it survives reordering; a
journey step to `step:<id>`; a screenshot to `screen:<src>`; a mockup to `mockup:<src>`; any other line by its place on the
page. Going to a thread on a folded line opens its fold. A thread whose line is gone is left
unplaced, in the shell's comment list.

## Publish

1. **Stage:** run this skill's `scripts/stage <out-dir>`, with `<out-dir>` a folder for this plan
   in the session's scratch directory. It prints the `PAGE` and `PLAN` paths.
2. **Write** the plan into `plan.json`, then run Check before publishing.
3. **Publish as a document** on the bus: put each screenshot under `screens/` and each mockup under
   `mockups/` in the stage folder, beside `index.html` and `plan.json`, and send `doc_publish` with
   the issue, a name for this plan (`store-design`), its title, and `path` the stage folder. The
   reply gives the link and the folder the version was kept in. The renderer reads `plan.json` beside
   it, and the coordinator frames the page under a live header of the issue and its approval.
   **Off the bus, publish an artifact** with the Artifact tool: `file_path` the `PAGE` path, `files`
   `{"plan.json": "<PLAN path>"}` plus each screenshot as `"screens/<name>.png": "<its path>"`
   and each mockup as `"mockups/<name>.html": "<its path>"`,
   and on the first publish only `capabilities` `{"comments": {"customAnchors": true}}` and
   `icon` `checklist`.
4. **Link:** give the user the link; for an artifact, also say Done, tell Claude sends the comments
   to you.
5. **Record and ask:** record the link and ask for approval as the `plan` skill says.
6. **Another plan:** stage a fresh folder and publish under a new name (a document) or without
   `url` (an artifact), so a new plan gets its own link.
7. **Later sessions:** to revise a document, copy the `folder` that `issues` lists for it into a
   fresh stage folder, revise `plan.json`, and publish under the same name. To revise an artifact
   after `/clear` or a resume, read the artifact, fetch
   `plan.json` with `path: "plan.json"`, stage into a fresh folder, put the fetched `plan.json`
   there, and publish with the artifact's `url`.
