---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan the user approves before it is built, published as a Claude artifact, recorded on the issue the work is tracked by, and approved by the user before anything changes. How the page itself is made is a separate skill the user may change (plan-page by default)."
---

# Plan

Every piece of work that changes something starts with a plan, and the user approves it before
anything is built. Never skip it, never pad it.

## The rule

1. **Plan first:** before changing any file, write the plan: what changes, why, and what only the
   user can decide.
2. **Publish it as an artifact:** a Claude artifact the user reads and comments on, so the plan is
   a page they can come back to, not a message that scrolls away.
3. **Record it:** on the bus, send `issue_plan` (issue, link, name) as soon as you first publish it,
   naming its part of the work (`Phase 2: the page`). Elsewhere, comment the link on the repo's
   issue tracker.
4. **Ask for approval:** ask the user to approve it, the way your brief says; build only once they
   have. When they approve in your session, send `issue_plan` again with `approved: true` at once.
   The bus is the record of approval: the user may also approve on their page, which records it and
   messages you, so check `issues` to know a plan is approved.
5. **Change means ask again:** when the user asks for changes, revise the plan, republish it at the
   same link, and ask again.

## How the page is made

Follow the skill the user gives you for making plan pages, `plan-page` unless they chose another.
With none, make the artifact your own way: the change at its shallowest first, then what happens
today, what changes, and the questions only the user can answer.

## Without artifacts

When the Artifact tool is missing (an account without claude.ai artifacts), write the same plan as
`PLAN.md` at the worktree's root, commit nothing of it, note its path on the issue with
`issue_comment` (`issue_plan` takes only a link), and ask for approval naming the file. Comments
come back in chat; work them in and ask again.

## Another plan

An issue keeps as many plans as the work needs. A new plan, such as the next phase, gets its own
artifact, so its link is new and its approval its own; republishing at an old link only revises
that plan.

## Reading comments

When woken by a comment thread sent to Claude, or told in chat, read the threads with
`ArtifactComments`. Work each into the plan, republish, reply in each thread with one line on what
changed, and resolve it.

## Later sessions

After `/clear`, a resume, or a new agent on the slot, find the plan on the issue: `issues` shows
each issue's `plans`, each with its name, link, and whether the user approved it. Read the artifact
with the Artifact tool's `action: "read"` and carry on from it.
