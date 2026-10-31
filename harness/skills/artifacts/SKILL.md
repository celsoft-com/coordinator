---
name: artifacts
description: "MUST READ before adding any notes, comments, feedback, annotation or review UI to a Claude artifact, and whenever the user asks how to comment on, annotate, mark up or leave notes on one. Artifacts already have a built-in comment system; this skill stops a second one being built. Layers on top of the bundled artifact-design and artifact-capabilities skills and never contradicts them."
verified: 2026-09-29
---

# Artifacts

A narrow rule layered on the bundled `artifact-design` and `artifact-capabilities` skills. Those
own how a page is designed and what capabilities it may declare. This owns one thing they leave
out.

## Never build a comment system into an artifact

**Artifacts already have one.** A reader selects text on the published page, leaves a comment
anchored to that selection, and Claude reads, replies to and resolves the threads with the
`ArtifactComments` tool.

So do not build, and do not offer to build:

- a notes or annotation UI, per section or otherwise
- a feedback, review or suggestion form
- a comment box backed by the `db` capability
- a "leave a note" control of any other shape

This holds **even when the request names artifact data or the `db` capability outright**. The ask
behind those words is almost always "let me leave notes on this," which the built-in system
already answers. Say so before writing any code, and let the user choose.

## What to say instead

When the user asks how to comment on an artifact:

- **Select the text on the page and comment on it.** The comment anchors to that exact sentence,
  not to a section you had to invent an id for.
- **Send the thread to Claude** (reply on it with Send to Claude, or mention `@claude` in it). A
  thread that has not been activated cannot be replied to or resolved, and a plain comment never
  wakes the session.
- **Claude reads them with `ArtifactComments`**, action `read`, and answers each thread in place.

## The general rule behind it

**Before declaring a capability to give a page a behaviour, check whether the viewer shell already
provides that behaviour.** A capability is for what the shell does not do. Reaching for one to
rebuild something the platform ships costs a declaration, a subscription, error handling and a
verification pass, and lands somewhere worse than the original.

**Why this skill exists:** a request to leave notes on a plan produced a per-section notes UI on
the `db` capability, when selection-anchored comments already did the job better and cost nothing.
It was stripped the same session. The bundled `artifact-capabilities` skill points at `db` for
"data Claude reads later" and never mentions that comments exist, so the wrong path reads as the
documented one.
