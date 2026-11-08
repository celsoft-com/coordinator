---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan the user approves before it is built, published as a document of its issue (or a Claude artifact off the bus), recorded on the issue the work is tracked by, and approved by the user before anything changes. How the page itself is made is a separate skill the user may change (plan-page by default)."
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
   the same name (a document) or at the same link (an artifact), and ask again. A document keeps every
   version, and the user sees which version they approved.

## In layers

A plan reveals a design carefully, never all at once.

1. **The approach first:** publish the approach (and what is not working, when the approach does
   not make it plain) and settle it with the user before writing more. Keep it current: when
   something learned changes the theory, rewrite it and what rests on it.
2. **Then the proof:** the data model, the mockups, or both, the data model first when the work
   changes it. Write each next layer only once the user has settled the one above it, and
   republish each time.
3. **Then stop:** add only what the data model and mockups leave unclear, and ask for approval to
   build once the plan holds what the work needs.

## Questions

Ask only to resolve a specific issue that came up on a path the user already chose.

1. **No interview:** never open with questions, never use them to steer the user toward a choice,
   and never quiz them step by step; a question with set answers boxes them in.
2. **Listen:** when the user is giving direction, take it in and follow it; reflect it back in a
   few lines, without asking anything.
3. **Drive or listen:** when the user says they are unsure what to do, or gives a broad problem
   with no direction, first ask whether they want you to drive or to listen and do as directed.

## How the page is made

Follow the skill the user gives you for making plan pages, `plan-page` unless they chose another.
With none, make the page your own way, in the layers above: the approach, what is not working,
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
