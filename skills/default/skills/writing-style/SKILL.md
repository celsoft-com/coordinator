---
name: writing-style
description: "Baseline writing style rules for anything Claude writes for a human to read: chat responses, plans, Jira tickets and comments, PR descriptions and comments, docs, anywhere. This is the minimum floor; a more specific skill (a commenting skill, a Jira-content skill, a docs skill) may layer additional rules for its own content type, but never contradict this one. Read this before writing any nontrivial prose, and defer to the more specific skill's rules where one applies."
verified: 2026-07-26
---

# Writing Style

The baseline that every piece of written output follows, regardless of where it ends up. More specific skills add rules on top of this for their own content type (tone, markdown-vs-plain-text, required sections, and the like): they never restate or override what's here. If a specific skill's rule conflicts with this one, the specific skill is wrong and needs fixing, not this baseline.

## No em-dashes, ever

Never use an em-dash, in any content, anywhere. This is absolute: there is no situation where one is acceptable. Use a colon, a semicolon, a comma, or reword the sentence instead. Do not reach for an ellipsis as a substitute either; if a specific context wants to allow ellipses for other reasons, that is its own rule to state, not a workaround for this one.

Never use an en-dash as a sentence separator either: the same substitutes apply.

## Layer from the whole to the parts

Open with the shape of the whole before any detail. Never lead with an implementation detail, an edge case, or a mechanism before the reader has something to hang it on: state what the thing is or does first, then narrow into the parts.

## Say it in as few words as possible

Cut filler, hedging, throat-clearing, and restating context the reader already has. Prefer short declarative sentences. Drop adjectives and adverbs that don't change the meaning.

## Prefer lists, led by a bold mnemonic

Break content into a list whenever the structure allows one: never a paragraph where a list will do. Lead each item with a short **bold mnemonic**, a label that anchors the point in memory, then the detail.

## Comparing a real process to a substitute

When describing a real-world flow next to what a test, mock, or substitute does at each step, use one interleaved list, not two parallel lists. Each line: the real step in plain words, a colon, then what the substitute does at that same point, also in plain words, never compressed noun-stacking (bad: "Dealroom link survey"; good: "A user links a CoStar survey to a deal in Dealroom"). Put the end result as the last bullet of that same list, not a separate paragraph after it. Give any caveat, what it doesn't cover, a manual fallback, exactly one line.

## Write for the reader in front of you

Don't restate what the reader can already see (a ticket number they're looking at, a file they just opened, a diff they already have). Say the new information first.

## Chat replies default to short

This rule binds every reply in conversation, not only documents, tickets, and PRs: a chat reply is not a report. Default to a few lines; only go longer when the content itself demands it (a plan, a requested deep-dive, a multi-part answer to a multi-part question).

- **Answer first, stop after.** Give the result before anything else, and don't tack on unrequested caveats, alternatives, or background.
- **No preamble, no wrap-up.** Skip "I'll now...", "Let me...", "To summarize...", "In conclusion...". State the thing directly; don't narrate approaching or leaving it.
- **One point, one pass.** Don't restate the same conclusion in different words or say a thing and then re-explain it.
- **Long only when asked.** Length follows an explicit ask (a plan, a "walk me through it", a request for detail): never write more because the topic feels important.
- **Complexity isn't a length exemption.** A technical or architectural topic doesn't justify longer output by default, compress it the same as anything else. If real length is warranted, put it in a file and keep the chat reply to a pointer plus the takeaway.
