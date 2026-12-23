---
name: questions
description: "MUST READ whenever you and the user are working toward a decision about one specific topic and there are many things to consider: several questions, concerns, findings, options or tradeoffs you would otherwise list in chat. A single question stays in chat (in your Runbook, on Coordinator's bus). Not for planning. Publishes the items to a Claude artifact where the user weighs each one's pros and cons, then approves or comments, reads the answers back, and removes each item once it is settled and recorded."
verified: 2026-10-28
---

# Questions

When you are working toward a decision about one specific topic and have many things for the
user to consider, put them on a page instead of listing them in chat:

- **Use it for:** several questions, concerns, findings, options or tradeoffs that each need the
  user's call, including the ones you turn up while answering something else.
- **Not for one question:** a single question stays in chat. For an agent Coordinator started it is a
  question in your Runbook (`step`, a Wait with `for: "answer"`), never chat, and a page of many is
  put to the user the same way: one question whose text gives the page's link and asks them to
  answer there and say when they're done.
- **Not for planning:** plans follow their own process.

Each item is a panel with its proposal, a Pros and a Cons section, an Approve checkbox, and a
comment box to change it or ask about it. One page per topic, kept for as long as the topic has
open items.

The page is a Claude artifact made of two files:

1. **`index.html`:** this skill's `assets/index.html`, a renderer that never changes.
2. **`questions.json`:** the open items, which you write and rewrite.

Answers live in the artifact's database, collection `responses`, one document per item id:
`{ approved, comment, updatedAt }`.

## questions.json

```json
{
  "title": "Auth Decisions",
  "problem": "Sessions expire mid-task, and people lose unsaved work.",
  "intro": "Tick to approve as written; comment to change it or ask.",
  "groups": [
    {
      "title": "Sessions",
      "note": "Optional text under the group heading.",
      "items": [
        {
          "id": "session-length",
          "title": "Sessions last 30 days",
          "proposal": "Keep a session for `30` days, renewed on use.",
          "why": "Why this question is being asked at all: the problem or event that raised it.",
          "versus": "What it is weighed against: today's behavior, or the option it competes with.",
          "pros": ["Each point one short sentence."],
          "cons": ["An empty list shows None."],
          "reply": "Optional: which comment this item came from, and your answer."
        }
      ]
    }
  ]
}
```

- **`problem`:** required; the one problem the whole page exists to solve, in the user's terms,
  shown above every item. Keep it current: when settling shrinks or changes what is left, rewrite
  it to the problem the remaining items still solve, so the user never loses the plot.
- **`id`:** kebab-case, unique, and never reused for a different question, since answers are
  keyed by it.
- **Text:** plain text, plus `` `code` `` and `**bold**`; nothing else is rendered.
- **One concern per item:** break the topic into every separate question, concern, finding or
  option, and give each its own item with its own proposal. Never fold several concerns into
  one item as its pros and cons.
- **One decision per item:** a proposal the user can approve with one tick. Split anything
  that needs two answers.
- **Why it came up:** every item has `why`, saying which part of `problem` it solves, and the
  finding or request that raised it, so the user never wonders why it is being considered. It sits
  above the proposal. An item that solves no part of `problem` belongs on another page, or nowhere.
- **A concrete example:** every `why` walks through one short, specific scenario drawn from the
  topic itself, showing what happens without the proposal, so the user can catch up without
  knowing the details. Explain any term the user may not know in plain words inside it, never
  by name alone.
- **Compared with something:** every item has `versus`, naming what it is weighed against: how
  things work today, or the option it competes with.
- **Pros and cons are differences:** each one says how the proposal is better or worse than
  `versus`, never something true of both. A different concern is a different item, not a con.
- **Real cons only:** a con is a lasting cost or risk of the outcome. One-time work to build it
  is not a con, and neither is a command the user only meets in an error message that names it.
- **Alternatives:** `versus` is the main alternative, so the user knows what approving rules out.
- **Suggestions in chat too:** when the user suggests another way while a page is open, add it
  as a new item to weigh instead of acting on it.
- **Settled items:** removed, never marked done. A page left with no open items is deleted;
  see [Settle](#settle).

## Publish

1. **Stage:** run this skill's `scripts/stage <out-dir>`, with `<out-dir>` a folder for this
   topic in the session's scratch directory, such as `<scratch>/questions/<topic>`. It prints:
   ```
   PAGE: <out-dir>/index.html
   QUESTIONS: <out-dir>/questions.json
   ```
2. **Write** the items into `questions.json`.
3. **Publish** with the Artifact tool:
   - `file_path`: the `PAGE` path.
   - `files`: `{"questions.json": "<QUESTIONS path>"}`.
   - `capabilities`: `{"db": {}, "comments": {}}`, on the first publish only.
   - `icon`: `checklist`, on the first publish only.
4. **Link:** give the user the artifact link.

## Read answers

The page has a **Done, tell Claude** button. It posts a comment on the page and sends it to
this session, which wakes you while the publish's watch has comment auto-replies armed.

1. **Woken by "Done answering":** list the `responses` collection with the `ArtifactData`
   tool, ignoring documents whose id is no longer in `questions.json`, then settle them.
2. **Close the loop:** reply in that comment's thread with one line on what changed, then
   resolve it with `ArtifactComments`.
3. **No button:** it hides when no session can receive it; the user then tells you in chat.

## Settle

For each item with an answer:

1. **Approved, no comment:** record the decision where the topic's decisions live (a design
   doc, a plan, the code), then remove the item.
2. **Approved, with a comment:** the comment refines the approval, never voids it. Record the
   decision as the proposal changed by the comment, then remove the item. Only when the
   comment raises something still to be answered (a question, a choice it leaves open) add a
   new item for just that, with a `reply` saying which approval it came from.
3. **Commented, not approved:** the commented item never stays. Remove it, and roll the comment into new
   items with new ids; carry forward whatever part of the original is still live, such as its
   proposal becoming the `versus` of a new item.
   - **A change:** a new item with the revised proposal.
   - **A question:** a new item whose `reply` answers it, with the proposal revised if the
     answer changes it.
   - **A suggestion** ("why not this", "let's do it like that"): never just adopt it; a new item
     proposing it, with its own alternative, pros and cons.
   - **Settled by the comment:** record it, and add nothing.
   - **`reply`:** on each new item, say in one sentence which comment it came from and what changed.
4. **Removed items:** delete their `responses` documents in one `batch`.
5. **Republish:** publish again with the same `file_path` and the `questions.json` entry in
   `files`.
6. **Nothing left open:** instead of republishing an empty page, close the loop on the "Done
   answering" thread first, then stop watching the artifact (`ArtifactComments`, `action:
   "watch"`, `on: false`) and delete it (`Artifact`, `action: "delete"`). Tell the user the page
   is gone and where its decisions were recorded.

Never remove an item before its decision is recorded somewhere lasting; the page is for open
items only.

## Later sessions

The scratch folder is gone. Read the artifact with `action: "read"` and fetch
`questions.json` with `action: "read"` and `path: "questions.json"`, run `scripts/stage` into a
fresh folder, put the fetched `questions.json` there, then publish with the artifact's `url`.

## Comments on the page

The comment box on each item is the answer field, not a notes system; the artifact's
built-in comments still work for anything else. See the `artifacts` skill.

Change the renderer only in this skill's `assets/index.html`.
