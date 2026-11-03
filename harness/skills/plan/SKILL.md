---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan Sean approves before it is built, sized to the work's effort and risk, from a few lines to a full design, with before and after screenshots of any UI it changes. Plans are written as data, plan.json, and published to a Claude artifact whose renderer this skill owns, where Sean comments on any line."
---

# Plan

Every piece of work that changes something starts with a plan, and Sean approves it before
anything is built. The plan scales with the work: never skip it, never pad it.

## Sizing

Pick the size by effort and risk, whichever is higher. Say the size in the plan's `status`, so
Sean can ask for more or less.

1. **Small:** a few files, nothing shared, easy to undo. Problem (one or two bullets), Approach
   (a few lines), Experience. One screen.
2. **Medium:** a feature or fix across a few layers. Add edge cases to the journey, Decisions,
   and Open questions.
3. **Large:** new concepts, many layers, or work other parts depend on. Add Terms and Scope.
   Work too big to settle in one plan splits into phases, each its own plan.

Risk raises the size even when the effort is small: changing a contract, a stored format, a shared
schema, security, anything that deletes or publishes, or anything hard to undo.

Every section is there because this work needs it; leave out any that would only restate another
or say nothing new. Use any other section the work calls for.

## The page

A plan is a Claude artifact made of two files:

1. **`index.html`:** this skill's `assets/index.html`, the renderer. Change it only here.
2. **`plan.json`:** the plan, which you write and rewrite.

```json
{
  "title": "Agent approval gates",
  "eyebrow": "seanodell/coordinator#agent-approval-gates",
  "marks": {
    "in": { "icon": "check", "color": "ok", "label": "In scope" }
  },
  "sections": [
    {
      "title": "Experience",
      "summary": "What the lines below add up to, in a sentence or two.",
      "lines": [
        { "label": "Plan", "text": "The agent stops on a prompt in its session asking Sean to approve its approach.", "lines": [] },
        { "mark": "in", "text": "A plain line, led by its mark's icon, or a bullet without one." }
      ]
    }
  ]
}
```

1. **Free form:** sections, their titles, and how lines nest are yours to choose, within Sizing.
2. **Text:** plain text, plus `` `code` `` and `**bold**`.
3. **Indented:** lines show indented under their section's heading and summary, each led by its
   mark's icon, its bold label, or else a bullet.
4. **Nesting:** when a line has parts, options, or cases, give it `lines` of its own; they show one
   step further in with a rule down their left, like a small table under it. Use it on purpose.
5. **Marks:** a line may name a `mark`, a kind of line drawn as a colored icon before its text,
   such as in scope, out of scope, or a constraint, instead of words like "In:" in the text. Define
   every mark in `marks`: an `icon` (`check`, `x`, `shield`, `alert`, `question`, `dot`, `arrow`,
   `link`, `file`, `layers`, `plus`, `sparkle`, `book`, `pencil`), a `color` (`ok`, `bad`,
   `warn`, `info`, `muted`), and a `label`; a section using marks shows their legend under its
   summary. Mark every line of a section or none.

## Decisions

Decisions holds only the choices a reviewer would approve or push back on: how the work is done
where it could reasonably be done another way, and the rules the parts rely on each other to keep.
Never restate the journey. Each line has a `label`, `text` the choice
in one sentence, `why` its reason, and `not` the main alternative it rules out; the page shows
`why` and `not` beneath the choice.

## Labels

1. **When:** give a line a `label` where a short bold name helps it scan: decisions, open
   questions. Leave it out where a plain line reads better: problem, terms, scope.
2. **Shape:** one to three words in sentence case, such as `Close guard`, shown bold in its own
   column before the text. The text says the rest without restating it.
3. **Comments:** a labelled line's comments anchor to its section and label, so they survive
   reordering; the same label may appear in two sections.

## Not in the plan

A plan says what Sean will get and the choices behind it, never which layers or files change.
Once he approves it, and before building, say in chat in a few lines which layers and files you
expect to touch and how, so he can catch a wrong turn; then build. A line with `files` (paths, one
per line, beside `text`) still renders, for the rare plan where a file is the point.

## Experience

Right after Problem, every plan shows what Sean will experience as a `journey`, drawn as a
swimlane: one lane per place he moves between, steps running down in order, each a card in its
place's lane. This is where the plan's behavior lives; there is no separate Behavior section.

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

1. **Happy path only:** the steps are the main line, seven or so at most; a step headline is a verb.
2. **Places:** the lanes, two to four, such as Web Page, Claude app, Herdr, console; icons
   `globe`, `phone`, `terminal`, `chat`, or any mark icon.
3. **Cards:** `who` acts, `does` is one plain sentence, `sees` is what Sean sees; no internals.
4. **Hops:** `via` labels the move into a step, most of all when the place changes.
5. **Edge cases:** only what the path does not already make apparent, folded under the step they
   leave from, each with `rejoin` naming the step it returns to, or `null` when it ends there.
6. **Size:** a small plan may have two steps; work Sean never sees says so in the summary, with no
   journey.

## Screenshots

Any plan whose work changes something a person sees must show it: a before and an after for
each changed screen, so Sean approves the look, not a description of it. Work with no visible
change has none, and says nothing about them.

1. **Before:** a screenshot of the screen as it is now, from the running app (for the
   coordinator, a `mise run sandbox`). A new screen has none.
2. **After:** a screenshot of a throwaway mockup of the proposed change, made before approval:
   the real page edited in place, or a static HTML copy using the app's own stylesheet. Undo the
   mockup before building; it is not the build.
3. **Widths:** at each width Sean uses the screen, phone and desktop where the layout differs.
4. **Taking them:** Playwright in Chrome, or whatever the repo already drives its page with;
   save each as a PNG under `screens/` beside `plan.json`.
5. **Where:** a **Screens** section right after Experience, one line per changed screen, its
   `screens` a list of `{ "src": "screens/<name>.png", "kind": "before" | "after", "caption" }`.
   Any other line may carry `screens` too. The page draws them side by side, stacked on a phone,
   each tappable full size and commentable on its own.

## Problem lines

Every line stating a problem says why it is one: what it costs, breaks, or risks, in the same line.

## Terms

A medium or large plan has a Terms section near the top naming each term or concept it uses, one line each:
`term` the term, `text` what it means here. A line with `term` shows as three columns: its mark's
icon, the term, and the meaning. Write each term in title case, as style guides capitalize
headings, and avoid articles where possible: `Closing Issue`, not "Closing an issue". Prepositions
stay where the term reads better with one, as in `Waiting on Sean`. Fold related terms that share a
stem into one, with the optional part in brackets: `Message [Type]`, not "Message and Message
Type". Mark each as `new` (this plan adds it), `changed` (it exists and this plan changes it,
saying how), or `existing` (there for reference), defined in `marks` as:

```json
"new": { "icon": "sparkle", "color": "info", "label": "New in this plan" },
"changed": { "icon": "pencil", "color": "warn", "label": "Exists, changed by this plan" },
"existing": { "icon": "book", "color": "muted", "label": "Exists, for reference" }
```

## Summaries

Every section has a `summary`: one sentence saying what its lines add up to, the "so what", never a
list of them. Whenever a line is added, changed, or removed, rewrite its section's summary to match.

## Saying it once

Say each thing in one place. A term is defined in Terms and only used elsewhere; a number or rule
appears in one section and nowhere else; Experience says what happens, Decisions what was
chosen to make it so.

## Header

`status` is one line saying what Sean is asked to do, such as `Waiting for your approval`. Mark the
section of questions he must answer with `"ask": true`; the header adds its count and a link to it.

## Comments

Comments are the artifact's own threads; the page builds no comment UI of its own (see
`artifacts`). In comment mode a tap on any line comments on it. The page takes over anchoring
(`customAnchors`): a line with a label anchors its threads to `line:<section>/<label>`, so they survive
reordering; a journey step anchors to `step:<id>`; a screenshot to `screen:<src>`; any other line anchors by its place on the page. A thread whose
line is gone is left unplaced, in the shell's comment list.

## Publish

1. **Stage:** run this skill's `scripts/stage <out-dir>`, with `<out-dir>` a folder for this plan
   in the session's scratch directory. It prints the `PAGE` and `PLAN` paths.
2. **Write** the plan into `plan.json`.
3. **Publish** with the Artifact tool: `file_path` the `PAGE` path, `files`
   `{"plan.json": "<PLAN path>"}` plus each screenshot as `"screens/<name>.png": "<its path>"`, and on the first publish only `capabilities`
   `{"comments": {"customAnchors": true}}` and `icon` `checklist`.
4. **Link:** give the user the link, and say Done, tell Claude sends the comments to you.
5. **Attach:** record the plan on the issue the work is tracked by. On the bus, send `issue_plan`
   (issue, link) when you first publish it, and again with `approved: true` once Sean approves it;
   a plan republished at the same link keeps its record. Elsewhere, comment the link on the repo's
   tracker per the `ticketing` skill. A cleared or new session then finds the plan from the issue.

## Reading comments

When woken by a thread sent to Claude, or told in chat, read the threads with `ArtifactComments`;
each thread's anchor names its line. Work each into `plan.json`, republish, reply in each thread with
one line on what changed, and resolve it.

## Later sessions

After `/clear`, a resume, or a new agent on the slot, find the plan on the issue: `issues` shows
each issue's `plan`, its link and whether Sean approved it.
Read the artifact with `action: "read"`, fetch `plan.json` with `path: "plan.json"`, stage into a
fresh folder, put the fetched `plan.json` there, and publish with the artifact's `url`.
