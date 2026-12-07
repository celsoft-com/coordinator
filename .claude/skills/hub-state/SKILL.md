---
name: hub-state
description: "MUST READ before changing anything in app/ that writes the hub's State: a new Event or Event field, a new field in any record (slot, issue, hub settings, throttle, landing...), a new kind of thing State keeps, anything that removes something, or data the mod keeps beside State. Covers how State's schema (app/mods/coordinator/shared/schema.js) keeps every reference valid by itself, what to declare and how, what never to write by hand, how removals that touch machines are decided first, and how to test it."
---

# Writing the hub's State

The hub's State never names what isn't there, and no code remembers to keep it so: `schema.js` declares every field,
and the one reducer (`state.js` `apply`) enforces it after every Event, on the hub and in the mod. Your job is to
declare, never to clean up.

## Every field is declared before it's written

As the hub appends an Event (`log.js`, `strict`), an Event adding a field `schema.js` doesn't declare is refused and
nothing is written. So a new field goes in `schema.js` in the same change, as one of:

1. **A reference** (`REFERENCES`): the field names something State keeps.
2. **Plain data** (`DATA`): text, times, numbers, settings, and history.

Paths: `.` between steps, `*` any key, `@` the keys themselves (when a map is keyed by the thing it refers to),
`[]` each item of a list, `**` everything below. Declare the narrowest path; `**` only for opaque blobs (a message,
a landing record, a profile) with no reference inside.

## A field that names something is a reference

Ask: if the thing it names went away, would this value be wrong? Then it's a reference. Write it as
`{ at, to, remove?, observed? }`:

1. **`to`:** the kind of target, a key of `TARGETS`: `machine`, `repo` (short name), `repoFull` (org/repo),
   `issue`, `slot` (repo@group of a listed repo), `profile`, `install`, `login`, `issueRepo` (one of the same issue's
   repos). Store each kind in one form; `repoAny` exists only for records from before that rule.
2. **What goes when the target goes:** by default the reference itself (a field cleared, a list item or map key taken
   out). Give `remove` (a prefix of `at`) when what holds it means nothing without it: a landing without its slot, a
   follower request without its repo, a reminder without its profile.
3. **`observed: true`** only for what the hub reads from the world (a machine's stats, gh's accounts, what a machine
   reports): naming what isn't there is dropped, never refused. Anything the user or an agent chooses is not observed:
   it's refused, so the mistake surfaces.

A new kind of thing State keeps gets a `TARGETS` entry (whether a value is there) and a `NAMED` entry (how a refusal
says it: "a repo on the hub's list"), then references to it.

## History isn't a reference

Who sent a message, who commented, who published a version, the slot a Change Summary came from: these record what
happened, under the names things had then. Declare them as data. They aren't taken out when their subject goes.

## Never write by hand

1. **No cleanup in a removal.** Removing something is one Event taking the thing itself away (`repos.set` without it,
   `profile.saved` null, `machine.removed`); everything naming it goes by the schema. Code that also edits issues,
   slots or settings to clean up after a removal is a bug waiting to drift.
2. **No existence checks instead of the schema.** A command may check first to give a friendlier refusal, but the
   schema is what guarantees it; never rely on a hand check alone.
3. **No apply without the reducer.** State changes only by Events through `apply`; never build or patch State another
   way.
4. **The past replays as it was.** Only Events the hub appended under the schema (marked `schema`) are enforced: an
   older Event, or an area's old files (`area.imported`), replays exactly as the hub applied it then, since what it
   named may come only later in the log. Never enforce on replay what wasn't enforced when written; the next Event
   under the schema puts right what's still missing. A change to the schema that would treat written Events
   differently raises `SCHEMA` (schema.js), so only Events written under it are held to it.

## Removing what has things outside State: decide first

Worktrees, branches and tokens on machines aren't State, so the schema can't take them, and they can't simply go. A
removal that would leave them behind has the hub read them first and asks (`work.js` `tied`, which the mod's
`removal.js` asks for): refused while an agent runs there, otherwise each one listed with what removing it would lose,
and the user removes them (branches kept), leaves them, or cancels. Then the hub does as decided, refusing a worktree
that now holds more than it showed, and appends the Event. A new removal of this kind adds a scope to `work.js`'s
`tied`, never its own reading.

## What's read from machines

Only the hub reads machines. What it reads (each machine's worktrees, its setup check) goes into State by the thing it
belongs to (`worktrees.<machine>`, observed references to the machine and repo), appended only when it changed, so
switching a machine off or taking a repo off the list takes it out by the schema, and every view follows at once. The
mod keeps nothing read from a machine beside State.

## Testing

1. **The reference itself:** in `app/tests/schema.test.js`, add it to `full()`, then test that removing its target
   takes it (or its holder) out, and that a strict Event making it point at what isn't there is refused with its
   `NAMED` words.
2. **Hub tests list what their State names,** as the user would: `makeRepo` on a hub lists the repo, `setHub(home, {
   machines: [...] })` switches machines on, accounts come from a `github.read`. A test that fails with "isn't a repo on
   the hub's list" is missing its setup, not a reason to loosen the schema.
3. **Before tightening a schema on a live hub,** dry-run it against that hub's State (read-only) and look at what it
   would take out and what it calls undeclared:

   ```sh
   cd ~/.local/share/coordinator && node --input-type=module -e '
   const { hubLog } = await import(process.cwd() + "/hub-log.js");
   const { dangling, undeclared } = await import("<worktree>/app/mods/coordinator/shared/schema.js");
   const s = hubLog().state();
   console.log(JSON.stringify({ dangling: dangling(s).map((d) => [d.at.join("."), d.value]), undeclared: undeclared(s) }, null, 1));'
   ```
