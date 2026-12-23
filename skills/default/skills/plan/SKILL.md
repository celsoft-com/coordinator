---
name: plan
description: "MUST READ before you plan a change, and at any Step that asks for a plan. A plan is the problem, the solution, and pros and cons, read in under a minute. A small change with nothing to decide needs no plan, and one with a single thing to decide is only that choice. Also how a plan's page is made and published."
---

# Plan

A plan is three parts, under 150 words in all:

1. **The problem:** what's wrong or wanted, in a sentence or two.
2. **The solution:** what you'll do about it, told as you would to someone who has never seen the code.
3. **Pros and cons:** what it gains and what it costs, one short sentence each, two or three of each.

That's all of it: no files, tests, steps, background or list of what's touched. Add more only when the user asks, for that plan.

## Which plan

- **Nothing to decide:** no plan. A small change the issue already settles, such as wording, another icon or color, or a fix with one obvious way, just gets built. Say why in a line and go on: on the bus, that's your why as you skip your Runbook's Wait for the plan's approval.
- **One thing to decide:** only the choice. When all you're unsure of is, say, which icon, the plan is the icons side by side with your pick, and none of the three parts.
- **A new design:** the three parts, with mockups. A screen, or a part of one, that isn't there yet. Changing text, an icon, a color or a control that already exists isn't a new design.
- **Anything else:** the three parts.

## What goes in

- **Choices first:** a choice only the user can make goes above the three parts, with your pick. Settle every other one yourself. What you must know before you can plan at all is a question in your Runbook, not a plan.
- **Cons that always go in:** anything that can't be undone, loses data or weakens security. Leave minor ones out.
- **Tenets:** check the plan against the repo's tenets. Mention one only when the plan would break it.
- **Plain words:** the user's, never the code's. Read it as they will, and cut what they don't need to say yes or no.

## The page

Run this skill's `scripts/stage <folder>` with a folder in your scratch directory, and fill in its `plan.json`. Coordinator draws the page, never you:

```json
{
  "title": "Sign-ins survive a restart",
  "choices": [{ "question": "Where sessions are kept", "options": ["On disk", "In Redis"], "pick": "On disk", "why": "Nothing new to run." }],
  "problem": "Every restart signs everyone out.",
  "solution": "Sessions are kept on disk and read back as the server starts.",
  "pros": ["Nobody signs in again after a deploy."],
  "cons": ["Anyone who can read the disk can read the sessions."]
}
```

A problem or solution may be a list of paragraphs.

- **Choices drawn:** an option may be `{ "label": "Box", "src": "icons/box.svg" }`, a picture in the folder. `pick` is its label.
- **Mockups:** `"mockups": [{ "label": "Empty list", "src": "mockups/empty.html", "width": "desktop" }]`, or `"phone"`. Build each from the app's own UI on made-up data, and make it one file with `scripts/inline <page.html> <out.html>`. A picture works too.
- **What the user asked for:** `"more": [{ "title": "Before you switch", ... }]`, holding any of `text`, `list` (`["..."]`), `table` (`[{ "name": "Draft PRs", "label": "Small", "text": "..." }]`) and `mockups`.

Anything else is refused. If the format lacks what the plan needs, `draft` and `open` an issue asking for it, tell the user, and publish what fits.

## Publishing

- **On the bus:** send `doc` with the folder as `path`, a name such as `keep-sessions`, and the title. Close your Step with that name as its result. Your Runbook asks the user to approve it, so never ask as a prompt (AskUserQuestion).
- **Comments:** each reaches you as it's made. Revise `plan.json` and publish under the same name, with `handled` naming those it answers: only they're cleared.
- **Off the bus:** publish the folder's files as a Claude artifact, or write the same parts in an uncommitted `PLAN.md`. Change nothing else until it's approved.
