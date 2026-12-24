---
name: plan
description: "MUST READ before you plan a change, and at any Step that asks for a plan. A plan is the problem, how it works today, the solution, and pros and cons, read in under a minute. A small change with nothing to decide needs no plan, and one with a single thing to decide is only that choice. Also how a plan's page is made and published."
---

# Plan

A plan is four parts, under 120 words in all:

1. **The problem:** what's wrong or wanted, in a sentence or two.
2. **How it works today:** a sentence or two, just enough to remind the reader or let them follow the solution. Never a full explanation or a before and after.
3. **The solution:** what you'll do about it, in a few sentences.
4. **Pros and cons:** what it gains and what it costs, one or two short sentences each.

Every part is direct and succinct, free of unnecessary words. Write for someone who doesn't know how things work now: explain any term of Coordinator's or the code's, or avoid it.

No files, tests, steps, list of what's touched, or other background. Add more only when the user asks.

## Which plan

- **Nothing to decide:** no plan. A small change the issue settles, such as wording, another icon or color, or a fix with one obvious way, just gets built. Say why in a line, on the bus as you skip your Runbook's Wait for its approval.
- **One thing to decide:** only the choice, such as the icons side by side with your pick, and none of the four parts.
- **A new design:** the four parts, with mockups. For a screen, or part of one, that isn't there yet. Changing text, an icon, a color or a control that already exists isn't a new design.
- **Anything else:** the four parts.

## What goes in

- **Choices first:** a choice only the user can make goes above the four parts, with your pick. Settle the rest yourself. What you must know before planning is a question in your Runbook, not a plan.
- **Cons that always go in, however many:** anything that can't be undone, loses data or weakens security.
- **Tenets:** check the plan against the repo's, and mention one only when the plan would break it.

## The page

Run this skill's `scripts/stage <folder>` on a scratch folder and fill in its `plan.json`. Coordinator draws the page, never you:

```json
{
  "title": "Sign-ins survive a restart",
  "choices": [{ "question": "Where sessions are kept", "options": ["On disk", "In Redis"], "pick": "On disk", "why": "Nothing new to run." }],
  "problem": "Every restart signs everyone out.",
  "today": "The server keeps who is signed in only in memory, which a restart clears.",
  "solution": "Sessions are kept on disk and read back as the server starts.",
  "pros": ["Nobody signs in again after a deploy."],
  "cons": ["Anyone who can read the disk can read the sessions."]
}
```

The problem and solution may each be a list of paragraphs.

- **Choices drawn:** an option may be `{ "label": "Box", "src": "icons/box.svg" }`, a picture in the folder. `pick` is its label.
- **Mockups:** `"mockups": [{ "label": "Empty list", "src": "mockups/empty.html", "width": "desktop" }]`, or `"phone"`. Build each from the app's own UI on made-up data, made one file with `scripts/inline <page.html> <out.html>`. A picture works too.
- **What the user asked for:** `"more": [{ "title": "Before you switch", ... }]`, holding any of `text`, `list` (`["..."]`), `table` (`[{ "name": "Draft PRs", "label": "Small", "text": "..." }]`) and `mockups`.

Anything else is refused. If the format lacks something, `draft` and `open` an issue asking for it, tell the user, and publish what fits.

## Publishing

- **On the bus:** send `doc` with the folder as `path`, a name such as `keep-sessions`, and the title. Close your Step with that name as its result. Your Runbook asks the user to approve it, so never ask as a prompt (AskUserQuestion).
- **Comments:** revise `plan.json` and publish under the same name, with `handled` naming those it answers: only they're cleared.
- **Off the bus:** publish the folder's files as a Claude artifact, or write the same parts in an uncommitted `PLAN.md`. Change nothing else until it's approved.
