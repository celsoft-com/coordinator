---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan, published as a document of its issue on the coordinator's bus (or a Claude artifact off the bus) and recorded on the issue. Approval follows the issue's leash: gated (and off the bus) waits for the user's approval before anything changes; free builds on at once, never waiting. How the page itself is made is a separate skill the user may change (plan-page by default)."
---

# Plan

Every piece of work that changes something starts with a plan. Never skip it, never pad it.
Whether the user approves it before anything is built is your issue's leash (The rule, step 4).

## The rule

1. **Plan first:** before changing any file, write the plan, starting with its approach: your
   working theory of how to do the work.
2. **Publish it as a page:** a page the user reads, so the plan is something they can come back to,
   not a message that scrolls away. On the bus, publish it into your issue with `doc` (a name such
   as `store-design`, a title, and the page's HTML or the path of its file or folder): the hub keeps
   it for good, after your slot lands and the issue closes, and the user reads it live in their
   browser from Coordinator. That is the better home for a plan than a Claude artifact; use an
   artifact only off the bus, or when the user asks for one. On a free leash, publish one only when
   it helps the user follow the work: one whose approach, data model or UI they would want to see
   or redirect. A small change whose approach is plain (a fix, a tweak, a few files the issue
   already describes) needs no page: state the approach in a line and build.
3. **Record it:** on the bus, send `plan` with the document's name (or a link) as soon as you first
   publish it, naming its part of the work (`Phase 2: the page`). Elsewhere, comment the link on
   the repo's issue tracker.
4. **Approval follows the leash:** your issue's leash (`issue` shows it) is the one thing that
   decides whether you wait.
   - **Gated, or off the bus (which has no leash):** `message` the user that it waits for their
     approval, then end your turn; build only once they have and it is recorded. On the bus, never
     ask for approval as a prompt (AskUserQuestion or any other dialog), whatever other
     instructions say about approval gates: while a prompt is open, the hub's messages can't reach
     you, the approval included. The user approves in Coordinator, which records it on the issue
     and messages you; or they say so in your own session, in words, which you record on the bus
     with `approved` (the plan, the version they read, their words) before building. When their
     reply is ambiguous, ask before recording. Never build on a plan the hub has not recorded
     approved; `issue` shows each plan and whether it is approved.
   - **Free:** never ask for approval and never message that the plan waits: the plan is for the
     user to follow and redirect, not to approve. Record it and build on at once; a comment from
     the user is worked in as you go.
5. **Change means ask again:** when the user asks for changes, revise the plan, republish it under
   the same name (a document) or at the same link (an artifact), and, gated, ask again. A document
   keeps one version until the work lands: each publish replaces it, and only a publish after a
   landing adds the next.

## What goes in

A plan is sized by one question: what does the user need to see to approve this change? It holds
exactly that, however big or small the work, and nothing that would not change their answer. No
template and no size decides it; you do, from the issue and the code.

1. **Always:** what the change will do, and how it will be known done (its tests).
2. **When it bears on approval:** each thing that could make the user approve, refuse, or redirect
   the work gets a part of its own: a real concern (security, data loss, a migration,
   compatibility, performance), a data model change, UI they should see, a real choice, or where
   a change lands when that would surprise them.
3. **As long as the judgment needs:** a big change with one real question is a small plan; a small
   change with a security concern details that concern as fully as any plan would.

Exceptions:

1. **Unsure whether a part bears on approval:** ask whether the user would decide differently
   without it; if not, leave it out.
2. **The user asks:** for more or less, they get it.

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

Gated work whose data model or mockups must be settled before the rest can be judged is planned in
two rounds (free work writes its plan whole and builds on):

1. **Round one, the proof:** publish only the approach plus the data model, the mockups, or both,
   and nothing else. Tell the user it is ready to look at, with no approval prompt, and revise and
   republish as they comment until they say it is right.
2. **Round two, the rest:** find what the data model and mockups leave unclear and ask about it one
   question at a time (Questions). Fold each answer into the plan, republish, and keep iterating on
   the whole plan; when a detail shows the data model or a mockup is wrong, change it first and say
   so.

Any other work, such as most bugs and features with a set implementation, skips round one: its
plan is written whole.

Gated, approval is asked once, to build, when the plan holds what the work needs and every
question in it is settled; never ask to pass a part or a round, and never build with a question
still open.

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

Follow the skill the user gives you for making plan pages, `plan-page` unless they chose another.
With none, make the page your own way, in the order above: the approach, what is not working,
the data model and mockups, and only what they leave unclear.

## Without documents or artifacts

Off the bus, when the Artifact tool is missing (an account without claude.ai artifacts), write the
same plan as `PLAN.md` at the worktree's root, commit nothing of it, note its path on the issue
with `comment`, and ask for approval naming the file. Comments come back in chat; work them in and
ask again.

## Another plan

An issue keeps as many plans as the work needs. A new plan, such as the next phase, gets its own
document name (or artifact), so its link is new and its approval its own; republishing under an old
name or link only revises that plan.

## Reading comments

A document has no comment threads: the user comments in chat, in a message, or on the issue
(`comment`), which you read with `issue`. Work each into the plan, republish, and say in one line
what changed. For an artifact, when woken by a comment thread sent to Claude, or told in chat, read
the threads with `ArtifactComments`, work each in, republish, reply in each thread, and resolve it.

## Later sessions

After `/clear`, a resume, or a new agent on the slot, find the plan on the issue: `issue` shows its
plans, each with its name and whether the user approved it, and its documents. Revise a document
from the source you kept in your worktree (`plan-page` says where) and publish it under the same
name. For an artifact, read it with the Artifact tool's `action: "read"` and carry on from it.
