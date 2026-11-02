---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan Sean approves before it is built, sized to the work's effort and risk, from a few lines to a full design. Plans are written as data, plan.json, and published to a Claude artifact whose renderer this skill owns, where Sean comments on any line."
---

# Plan

Every piece of work that changes something starts with a plan, and Sean approves it before
anything is built. The plan scales with the work: never skip it, never pad it.

## Sizing

Pick the size by effort and risk, whichever is higher. Say the size in the plan's `status`, so
Sean can ask for more or less.

1. **Small:** a few files, nothing shared, easy to undo. Problem (one or two bullets), Approach
   (a few lines), Files. One screen.
2. **Medium:** a feature or fix across a few layers. Add Behavior, Design, and Open questions.
3. **Large:** new concepts, many layers, or work other parts depend on. Add Terms, Scope, Layers,
   and Contracts. Past about 15 files, split into phases, each its own plan.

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
      "title": "Behavior",
      "summary": "What the lines below add up to, in a sentence or two.",
      "lines": [
        { "mnemonic": "Gated start", "text": "A gated agent asks Sean to approve its approach first.", "lines": [] },
        { "mark": "in", "text": "A plain line, led by its mark's icon, or a bullet without one." }
      ]
    }
  ]
}
```

1. **Free form:** sections, their titles, and how lines nest are yours to choose, within Sizing.
2. **Text:** plain text, plus `` `code` `` and `**bold**`.
3. **Indented:** lines show indented under their section's heading and summary, each led by its
   mark's icon, its bold mnemonic, or else a bullet.
4. **Nesting:** when a line has parts, options, or cases, give it `lines` of its own; they show one
   step further in with a rule down their left, like a small table under it. Use it on purpose.
5. **Marks:** a line may name a `mark`, a kind of line drawn as a colored icon before its text,
   such as in scope, out of scope, or a constraint, instead of words like "In:" in the text. Define
   every mark in `marks`: an `icon` (`check`, `x`, `shield`, `alert`, `question`, `dot`, `arrow`,
   `link`, `file`, `layers`, `plus`, `sparkle`, `book`, `pencil`), a `color` (`ok`, `bad`,
   `warn`, `info`, `muted`), and a `label`; a section using marks shows their legend under its
   summary. Mark every line of a section or none.

## Mnemonics

1. **When:** give a line a `mnemonic` when it will be discussed, changed, or traced: behavior,
   design, layers, contracts, open questions. Leave it out where a plain line reads better: problem,
   terms, scope, and files.
2. **Shape:** one to three words in sentence case, such as `Close guard`, shown bold in its own column before the text.
   The text then says the rest without restating it, and never leads with a bold label of its own.
3. **Unique:** across the whole plan, since comments anchor to it; the page warns of a duplicate.
4. **Steady:** keep a mnemonic through rewording and moves, so its comments stay with it; change it
   only when the line's meaning changes.

## Files

The Files section lists each file the plan changes, one line per change: `files` the paths, in
full, and `text` briefly how. A line with `files` shows as two columns: the files, one per line,
and the description.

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
appears in Design and nowhere else; Behavior says what happens, Design how.

## Header

`status` is one line saying what Sean is asked to do, such as `Waiting for your approval`. Mark the
section of questions he must answer with `"ask": true`; the header adds its count and a link to it.

## Comments

Comments are the artifact's own threads; the page builds no comment UI of its own (see
`artifacts`). In comment mode a tap on any line comments on it. The page takes over anchoring
(`customAnchors`): a line with a mnemonic anchors its threads to `line:<mnemonic>`, so they follow
it through any move or restructure; any other line anchors by its place on the page. A thread whose
line is gone is left unplaced, in the shell's comment list.

## Publish

1. **Stage:** run this skill's `scripts/stage <out-dir>`, with `<out-dir>` a folder for this plan
   in the session's scratch directory. It prints the `PAGE` and `PLAN` paths.
2. **Write** the plan into `plan.json`.
3. **Publish** with the Artifact tool: `file_path` the `PAGE` path, `files`
   `{"plan.json": "<PLAN path>"}`, and on the first publish only `capabilities`
   `{"comments": {"customAnchors": true}}` and `icon` `checklist`.
4. **Link:** give the user the link, and say Done, tell Claude sends the comments to you.

## Reading comments

When woken by a thread sent to Claude, or told in chat, read the threads with `ArtifactComments`;
each thread's anchor names its line. Work each into `plan.json`, republish, reply in each thread with
one line on what changed, and resolve it.

## Later sessions

Read the artifact with `action: "read"`, fetch `plan.json` with `path: "plan.json"`, stage into a
fresh folder, put the fetched `plan.json` there, and publish with the artifact's `url`.
