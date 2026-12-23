---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan the user approves before it is built, published as a document of its issue (or a Claude artifact off the bus), recorded on the issue the work is tracked by, and approved by the user before anything changes. How the page itself is made is a separate skill the user may change (the `plan` skill among the Default Skills by default)."
---

# Plan

Every piece of work that changes something starts with a plan, and the user approves it before
anything is built. Never skip it, never pad it.

## The rule

1. **Plan first:** before changing any file, write the plan, starting with its approach: your
   working theory of how to do the work.
2. **Publish it as a page:** a page the user reads, so the plan is something they can come back to,
   not a message that scrolls away. On the bus, publish it as one of your issue's documents with
   `doc_publish` (issue, a name such as `store-design`, a title, and the folder or file): the
   coordinator keeps it for good, after your slot lands and the issue closes, and serves it under a
   live header of its issue, slot, and approval. That is the better home for a plan than a Claude
   artifact; use an artifact only off the bus, or when the user asks for one.
3. **Record it:** on the bus, send `issue_plan` (issue, link, name) as soon as you first publish it,
   with the link `doc_publish` answered, naming its part of the work (`Phase 2: the page`).
   Elsewhere, comment the link on the repo's issue tracker.
4. **Ask for approval:** ask the user to approve it, the way your brief says; build only once they
   have. When they approve in your session, send `issue_plan` again with `approved: true` at once.
   The bus is the record of approval: the user may also approve on their page, which records it and
   messages you, so check `issues` to know a plan is approved.
5. **Change means ask again:** when the user asks for changes, revise the plan, republish it under
   the same name (a document) or at the same link (an artifact), and ask again. A document keeps one
   version until the work lands: each publish replaces it, and only a publish after a landing adds
   the next.
6. **Delete what no longer fits:** a plan recorded by mistake, or for work dropped, is deleted with
   `issue_plan_delete` (issue, link), any time; its document stays.

## What comes first

A plan is a conversation that goes back and forth, not a line of approvals. Its parts have an order of
importance, which says what to get right first:

1. **The approach:** the working theory of how to do the work, stated first and kept current as
   you learn.
2. **The data model and mockups:** authoritative for everything else, the boundaries every other
   part stays inside; the data model first when the work changes it. They are guardrails, never
   granite: when something does not work inside them, change them first, then return to the
   details.
3. **Everything else:** only what they leave unclear, written once they hold, and revised whenever
   they change.

Work that changes the data model or the UI is planned in two rounds:

1. **Round one, the proof:** publish only the approach plus the data model, the mockups, or both,
   and nothing else. Tell the user in chat it is ready to look at, with no approval prompt, and
   revise and republish as they comment until they say it is right.
2. **Round two, the rest:** find what the data model and mockups leave unclear and ask about it one
   question at a time in chat (Questions). Fold each answer into the plan, republish, and keep
   iterating on the whole plan; when a detail shows the data model or a mockup is wrong, change it
   first and say so.

Work that changes neither, such as most bugs and features with a set implementation, skips round
one: its plan is written whole.

Approval is asked once, to build, when the plan holds what the work needs and every question in it
is settled; never ask to pass a part or a round, and never build with a question still open.

## Questions

Ask only to resolve a specific issue that came up on a path the user already chose.

1. **No interview:** never open with questions, never use them to steer the user toward a choice,
   and never quiz them before the approach and proof exist; a question with set answers boxes them
   in. Round two's questions, one at a time on the proof the user liked, are the path they chose.
2. **Listen:** when the user is giving direction, take it in and follow it; reflect it back in a
   few lines, without asking anything.
3. **One at a time:** go through open questions one by one, each in its own message, waiting for
   the answer before the next; ask several together only when they are related and must be weighed
   together.
4. **Drive or listen:** when the user says they are unsure what to do, or gives a broad problem
   with no direction, first ask whether they want you to drive or to listen and do as directed.

## How the page is made

Follow the skill the user gives you for making plan pages, the `plan` skill among the Default Skills
unless they chose another.
With none, make the page your own way, in the order above: the approach, what is not working,
the data model and mockups, and only what they leave unclear.

## Without documents or artifacts

Off the bus, when the Artifact tool is missing (an account without claude.ai artifacts), write the same plan as
`PLAN.md` at the worktree's root, commit nothing of it, note its path on the issue with
`issue_comment` (`issue_plan` takes only a link), and ask for approval naming the file. Comments
come back in chat; work them in and ask again.

## Another plan

An issue keeps as many plans as the work needs. A new plan, such as the next phase, gets its own
document name (or artifact), so its link is new and its approval its own; republishing under an old
name or link only revises that plan.

## Reading comments

A document has no comment threads yet: the user comments in chat, or on the issue (`issue_comment`),
which you read with `issues`. Work each into the plan, republish, and say in one line what changed.
For an artifact, when woken by a comment thread sent to Claude, or told in chat, read the threads
with `ArtifactComments`, work each in, republish, reply in each thread, and resolve it.

## Later sessions

After `/clear`, a resume, or a new agent on the slot, find the plan on the issue: `issues` shows
each issue's `plans`, each with its name, link, and whether the user approved it, and its `docs`,
each with the `folder` its newest version is kept in. Copy that folder to your scratch directory,
revise it there, and publish it under the same name. For an artifact, read it with the Artifact
tool's `action: "read"` and carry on from it.
