---
name: plan
description: "MUST READ before starting any piece of work that changes something, however small: every change gets a plan, published as a page (a document of its issue on the coordinator's bus, or a Claude artifact off the bus). On the bus, whether the user approves it and what comes next is your Runbook's, never this skill's; off the bus, the user approves it before anything changes. How the page itself is made is a separate skill the user may change (plan-page by default)."
---

# Plan

Every piece of work that changes something starts with a plan. Never skip it, never pad it.
On the bus, whether the user approves it, and what happens then, is your Runbook's.

## The rule

1. **Plan first:** before changing any file, write the plan, starting with its approach: your
   working theory of how to do the work.
2. **Publish it as a page:** a page the user reads, so the plan is something they can come back to,
   not a message that scrolls away. On the bus, publish it into your issue with `doc` (a name such
   as `store-design`, a title, and the page's HTML or the path of its file or folder): the hub keeps
   it for good, after your slot lands and the issue closes, and the user reads it live in their
   browser from Coordinator. That is the better home for a plan than a Claude artifact; use an
   artifact only off the bus, or when the user asks for one.
3. **Hand it on:** on the bus, close the Runbook Step you planned in with the document's name as its
   result (`step` with close true and result): a later Step that waits on its approval puts it
   before the user then, and one that doesn't goes on. Elsewhere, comment the link on the repo's
   issue tracker.
4. **Approval is the Runbook's:** on the bus, a Wait Step on the document's approval holds your
   Runbook until the user approves it, and you're handed your next Step then; with no such Step,
   carry on with your next one. Never ask for approval as a prompt (AskUserQuestion or any other
   dialog), whatever other instructions say about approval gates: while a prompt is open, the
   hub's messages can't reach you, the approval included. The user approves in Coordinator, or
   says so in your own session, in words, which you record on the bus with `approved` (the
   document, the version they read, their words); when their reply is ambiguous, ask before
   recording. Off the bus, `message` the user that it waits for their approval, then end your turn,
   building only once they have.
5. **Change means review again:** when the user asks for changes, revise the plan and republish it
   under the same name (a document) or at the same link (an artifact); a Wait on it puts the new
   version before the user. Each publish adds the document's next version, and every one stays.

## What goes in

A plan is high level: what the user needs to understand the change and judge it, in plain words,
a few lines a part. By default it has four parts, and nothing else:

1. **The problem:** what's wrong or wanted, with the context a reader needs to see why it matters.
2. **The solution:** what the change does about it, at a high level: the approach, not its parts.
3. **Pros and cons:** what it gains, and what it costs or risks. Name every real risk you know of
   here (security, data loss, a migration, compatibility), since the user won't ask about one
   they can't see.
4. **What it affects:** the parts of the system, other work, and people it touches, and what it
   leaves alone when that would surprise them.

Detail goes in only where the user asks for it: a data model, the tests, the files, a screen, a
risk worked through. When they ask about something, add a part on that alone and republish;
everything else stays high level.

Exceptions:

1. **A real choice:** when the solution turns on a choice that is the user's to make, name it in
   the solution with the option you'd take and why.
2. **The user asks:** for more or less, they get it, for that plan.

## Questions

Ask only to resolve a specific issue that came up on a path the user already chose.

1. **No interview:** never open with questions, and never use them to steer the user toward a
   choice.
2. **Listen:** when the user is giving direction, take it in and follow it; reflect it back in a
   few lines, without asking anything.
3. **One at a time:** each on its own, waiting for the answer before the next: on the bus, a
   question in your Runbook (`step`, a Wait with `for: "answer"`); elsewhere, its own message.

## How the page is made

Follow the skill the user gives you for making plan pages, `plan-page` unless they chose another.
With none, make the page your own way, with the four parts above.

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
