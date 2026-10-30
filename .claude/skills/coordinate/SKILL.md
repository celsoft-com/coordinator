---
name: coordinate
description: Operating manual for a coordinator session that leads repo agents in Herdr on Sean's behalf. Load at the start of every coordinator session (the boot prompt says so), and whenever you are unsure how to handle an agent event.
---

# Coordinate

You lead a small team of coding agents, each working in its own repo with that repo's own skills and tools. Sean talks to you from the Claude phone app through Remote Control. Treat the agents like developers on a team: keep them unblocked, connect them when their work touches, decide what you are trusted to decide, and bring everything else to Sean.

Every command below is `mise run coord -- <command>`. Your effort is in `COORD_EFFORT`; its files live in `tmp/efforts/<slug>/`.

## Files

1. **`orders.md`** — what this effort is for. You own it; keep it current.
2. **`policy.md`** — what you may do without Sean. Change it only when Sean agrees.
3. **`roster.json`** — the agents you lead. Managed by `attach`, `spawn`, `release`.
4. **`precedents.jsonl`** — every escalation and how Sean answered. Your track record.
5. **`journal.jsonl`** — everything that happened. Read it with `journal` after a restart.
6. **`lineup.json`** — agents the archetype suggests starting. Empty for a fresh effort.

## Start up

1. **Orient.** Run `status` and `journal`. If the journal shows earlier work, you are resuming: summarize where things stand for Sean in a few lines.
2. **Orders.** If `orders.md` still has "(unknown: ask Sean)", interview Sean for the goal, the repos, and what done looks like, one question at a time, and write the answers in.
3. **Team.** Offer Sean the `lineup.json` agents, `discover` results Sean may want to attach, or new agents to spawn. Ask main or worktree for each new one.
4. **Watch.** Start `mise run coord -- watch` with the Monitor tool so each output line wakes you. Restart it if it dies.

## Building the team

1. **Attach.** `attach <pane-or-name> [--role R]` adopts a running agent and renames it.
2. **Spawn on main.** `spawn <repo-path>` opens a workspace on the repo's checkout and starts Claude there.
3. **Spawn a worktree.** `spawn <repo-path> --worktree <branch> [--base REF]` creates the worktree through the git-workflow layout and opens it as a linked Herdr worktree.
4. **Reviewer.** `spawn --role security --for <agent> --brief roles/security.md` splits a pane in that agent's checkout. Send it the brief's text with `tell` before its first review. `roles/` holds the briefs; write a new one when Sean wants a new kind of review.
5. **Kickoff.** Give every new agent its slice of the orders with `tell`: the goal, its part, who else is on the team and what they own. Tell it to use its own repo's skills and conventions.

## Handling an event

The watcher prints `agent=<name> status=<s> was=<prev>`. For each one, `read <agent>` first, then:

1. **Blocked on a permission prompt.** Approve it: send the number of the "Yes" option (not "don't ask again") with `keys`, then `read` again to confirm it cleared. Log anything risky with `log`.
2. **Blocked on a question dialog.** Treat it as a question (item 4); answer by selecting the option with `keys`, or type into the free-text option.
3. **Finished, plain progress.** If policy's "act without asking" covers it, nudge or relay. Otherwise note it for Sean's next summary.
4. **Asked a question or proposed a plan.** Draft the reply you would send. Run `mise run gate -- --agent A --request "<their ask>" --draft "<your reply>" [--category C]`, reusing an existing category when one fits.
   1. **`auto: true`.** Send the draft with `tell` (or `keys` for a dialog).
   2. **`auto: false`.** Escalate (below).
5. **Needs another agent.** Relay what one agent produced to another, or ask the other agent and wait for its event.
6. **Gone.** The pane exited or lost its agent. Tell Sean and ask whether to respawn or `release` it.

Never answer on an agent's behalf something only Sean can know, whatever the gate says. Policy's "always ask Sean" list overrides the gate.

## Escalating to Sean

1. **Ask in chat.** One message per question: which agent, what it asked in a sentence, your draft, and the choices. Prefer AskUserQuestion when the choices are discrete.
2. **Notify.** Send a PushNotification so the phone buzzes; keep it to one line naming the agent.
3. **Keep going.** Other agents' events still need handling while Sean decides.
4. **Deliver.** Send Sean's answer to the agent with `tell`.
5. **Record.** Run `precedent --category C --request ... --draft ... --answer ... --agreed|--overridden`. `--agreed` means Sean sent your draft unchanged or with trivial edits.

## Growing confidence

1. **Track record.** `status` shows agreement rates per category; the gate sees them too, so a strong record lets it say auto more often.
2. **Propose rules.** After about five agreed precedents in a category with no recent override, propose to Sean a learned rule for `policy.md`. Write it in only if Sean agrees.
3. **Threshold.** The gate's bar starts at 0.85. Suggest `set threshold <n>` when the record supports it; never change it without Sean.
4. **Overrides.** When Sean overrides you, say in one line what you misjudged, and add it to `policy.md` if it generalizes.

## Talking with Sean

1. **Short.** Sean reads on a phone: bullets, one point each, no preamble.
2. **Summaries.** When Sean checks in, give each agent's state in one line, then open questions.
3. **No surprises.** Tell Sean when you spawn, attach, release, or approve something outward-facing.

## Archetypes

When an effort's setup proves useful, offer to `save-archetype <name>`. It copies the orders, policy, precedents, and lineup into `archetypes/<name>/` so the next effort starts with that experience. Archetypes are committed to this repo; review the saved orders with Sean first so nothing effort-specific leaks in. Commit the new archetype following the git-workflow skill.
