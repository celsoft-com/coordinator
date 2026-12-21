---
name: plan-page
description: "How to make a plan page, the page the plan skill requires (a document of its issue on the coordinator's bus, else a Claude artifact): high level by default, the problem, the solution, its pros and cons, and what it affects, in plain words, with detail (a data model, tests, files, a screen, a mockup) added only where the user asks for it. Plans are written as data, plan.json, and published with this skill's renderer. Read it with the plan skill whenever you publish a plan."
---

# Plan page

The `plan` skill says every change gets a plan, published as a page: on the coordinator's bus, one
of its issue's documents; elsewhere, a Claude artifact. This skill is how that page is made.

## What a plan page holds

A plan page is high level, so the user sees what's wrong and what the change does at a glance.
By default it has four sections, a few lines each, in this order:

1. **The problem:** what's wrong or wanted, and the context a reader needs to see why it matters.
2. **The solution:** what the change does about it, at a high level.
3. **Pros and cons:** each line labelled Pro or Con; every real risk you know of is a Con.
4. **What it affects:** the parts of the system, other work and people it touches.

The title and `gist` say the change in a sentence. Add a section only where the user asks for
it: a data model, the tests, the files, a screen, a risk worked through. Each such section is about
that one thing, as deep as they asked, and the rest stays high level.

## Write plainly

1. **Plain words:** one sentence per line, no dashes, the user's own style rules wherever they have
   some, and the repo's terms as it writes them.
2. **Context before detail:** say why before how; a reader new to the work should follow it.
3. **No history:** a plan is how the work will be, never a record of what was asked or ruled out.
4. **Summaries:** every section's `summary` says what its lines add up to, true on its own.

## Check before publishing

Read it top down, as the user will: would they understand the problem and the solution from the
first two sections alone? Is every risk you know of among the cons? Is there detail they didn't
ask for? Cut it, then publish.

## The page

A plan is a page made of two files, published as a document (or an artifact):

1. **`index.html`:** this skill's `assets/index.html`, the renderer. Change it only here.
2. **`plan.json`:** the plan, which you write and rewrite.

```json
{
  "title": "Sign-ins survive a restart",
  "eyebrow": "acme/api#keep-sessions",
  "status": "Waiting for your approval",
  "gist": "Sessions are kept on disk, so a restart no longer signs everyone out.",
  "sections": [
    {
      "title": "The problem",
      "summary": "Every restart signs every user out.",
      "lines": [{ "text": "Sessions live only in the server's memory, so a deploy ends them all." }]
    },
    { "title": "The solution", "summary": "...", "lines": [] },
    {
      "title": "Pros and cons",
      "summary": "...",
      "lines": [{ "label": "Pro", "text": "..." }, { "label": "Con", "text": "..." }]
    },
    { "title": "What it affects", "summary": "...", "lines": [] }
  ]
}
```

1. **Gist:** the change in a sentence, a string or a list of up to three, drawn large under the title.
2. **Header:** `status` is one line saying what the user is asked to do.
3. **Summaries:** every section has a `summary`, one sentence true on its own.
4. **Text:** plain text, plus `` `code` ``; `**bold**` and `*italics*` sparingly.
5. **Labels:** a short `label` (one to three words) where it helps a line scan, such as Pro and Con.
6. **Nesting:** a line's own `lines` show one step further in, for a detail the user asked about.
7. **Fold:** `fold: true` on a section shows its heading and summary, its lines behind a toggle.
8. **Diagrams:** a line's `diagram` draws boxes in rows with labelled arrows:
   `{ "nodes": [{ "id", "label", "note"?, "row"? }], "edges": [{ "from", "to", "label" }] }`.
9. **Marks:** a line's `mark` names an icon defined in `marks` (`{ "icon", "color", "label" }`),
   for a list where a colored icon says more than a word.

## When the user asks for more

The renderer draws more than the four sections need; use each only when the user asks for what it
shows.

1. **A diagram** (a line's `diagram`): how things relate, or the states a record moves through.
2. **A journey** (a section's `journey`): a flow across places, as lanes of steps.
3. **Mockups** (a line's `mockups`, each `{ "src": "mockups/<name>.html", "caption", "width": "phone" | "desktop" }`):
   a screen as proposed, built from the repo's own UI on mock data and inlined into one file with
   this skill's `scripts/inline <page.html> <out.html>`.
4. **Screenshots** (a line's `screens`, each `{ "src": "screens/<name>.png", "caption" }`): a
   proposed screen where no mockup is practical.
5. **Files** (a line's `files`): where it changes, when the user asks.

A journey is `{ "places": [{ "id", "name", "icon" }], "steps": [{ "id", "title", "place", "who",
"via"?, "does", "sees"?, "edges"?: [{ "title", "text", "rejoin" }] }] }`.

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
2. **Write** the plan into `plan.json`, then check it (above).
3. **Publish as a document** on the bus: put each screenshot under `screens/` and each mockup under
   `mockups/` in the stage folder, beside `index.html` and `plan.json`, and send `doc` with a name
   for this plan (`store-design`), its title, and `path` the stage folder; it goes into your
   issue, a new version each time. The renderer reads `plan.json` beside it;
   the user opens it from the issue in Coordinator.
   **Off the bus, publish an artifact** with the Artifact tool: `file_path` the `PAGE` path, `files`
   `{"plan.json": "<PLAN path>"}` plus each screenshot as `"screens/<name>.png": "<its path>"`
   and each mockup as `"mockups/<name>.html": "<its path>"`,
   and on the first publish only `capabilities` `{"comments": {"customAnchors": true}}` and
   `icon` `checklist`.
4. **Link:** for an artifact, give the user the link, and say Done, tell Claude sends the comments
   to you.
5. **Hand it on:** on the bus, close the Step you planned in with the document's name as its
   result (the `plan` skill's The rule); elsewhere, record the link.
6. **Another plan:** stage a fresh folder and publish under a new name (a document) or without
   `url` (an artifact), so a new plan gets its own link.
7. **Later sessions:** to revise a document, keep its stage folder in your worktree (git ignores
   it there or you remove it before landing), revise `plan.json`, and publish under the same name. To revise an artifact
   after `/clear` or a resume, read the artifact, fetch
   `plan.json` with `path: "plan.json"`, stage into a fresh folder, put the fetched `plan.json`
   there, and publish with the artifact's `url`.
