// The Features' data sides (CLAUDE.md, Features as plugins): each a `shared/feature-<name>.js` module whose default
// export declares a Feature's data on a record, a slot's, a group's, a repo's or the hub's one, kept under
// `<slots|groups|repoPlugins|hubPlugins>.<key>.plugins.<name>` (a repo's keyed by its short name, since State's `repos`
// is a list; the hub's by `hub`),
// which the core keeps without knowing any Feature: the schema declares its fields (schema.js), the one Event
// `plugin.changed` runs its change (state.js), the one command `coord feature` checks who may and appends it (coord.js),
// and its bus type is made from it (bus.js). A new Feature is a module listed here and its UI side listed in
// features.js; nothing else changes. Pure: loaded by Node on the hub and machines, and by the mod.
//
// A Feature declares:
// - `name`: its key under `plugins`, lowercase words joined by dashes.
// - `on`, optional: the records it keeps its data on, "slots" (the default), "groups", "repos" or "hub" (the hub's one
//   record, named `hub`; the hub has no agent of its own, so `own` is the user alone there, and a repo's are its slots'
//   agents).
// - `fields`: the paths it keeps under its key, in schema.js's own form (`next`, `items.[].id`); anything else is
//   refused as the hub appends it.
// - `references`, optional: those of its fields that name something State keeps, as schema.js's REFERENCES say them,
//   their paths (`at`, `remove`) under its key: { at: "items.[].repo", to: "repo", remove: "items.[]" }.
// - `empty()`: its data on a record that has none yet.
// - `change(data, change, { at, slot | group, by, record, state, refuse })`: its new data from one change (plain JSON,
//   as its UI or bus type sends it) made by `by` (the agent's slot, or null for the user) on the record named (`slot`
//   or `group`, as it is in `record`, State being `state`), never touching `data`; `refuse(why)` refuses the change,
//   writing nothing.
// - `writers`: who may change it: "user" (the user, for any record), "own" (the user, or the record's own agent: a
//   slot's, or a group's lead) or "agents" (the user, or any agent).
// - `tell(change, before, after, { key, record, by })`, optional: what to tell the record's owner when someone else
//   changed it (a slot's agent; the user, of a group an agent changed), or null for nothing; `record` as it is after,
//   `by` who changed it. A change `change` answers with `data` itself (a read) writes nothing and tells no one.
// - `bus`, optional: its bus type for agents, changing their own slot's data (or their group's, `on: "groups"`):
//   `{ type, about, short, body, required }`, the body being the change.
// - `answer(after, { state, key, by, change, before })`, optional: what a change is answered with (its bus type's answer
//   included), instead of its data after.
// - `shipped(data)`, optional, for one kept on the hub: the change that brings its data in line with Coordinator's
//   code, or null when it is; the hub's server makes it as it starts, as the user.
// - `wait`, optional: a kind of Wait of its own, which a Runbook holds and the user decides there (shared/waits.js):
//   { for, form, check, says, asks?, also?, over?, refuses?, quiet? }: `for` what its Step's `with.for` names it by; `form` its `with`
//   as agents are told it, and `check(with)` whether one is well formed; `says(step)` what's asked of the user, as words
//   after "to" ("review the script a/b"); `asks(state, slot, step)` false once the user has decided and it's being
//   carried out, so its buttons, notice and dot go though it still runs; `also(step)` whether a running Step of another
//   kind waits on it, asked for the same way; `over(state, slot, step)` how it's over, from State ({ note, result? }), or null
//   while it waits, none for one only a close ends; `refuses(state, slot, step, { note, result })` why it can't be closed
//   so, or null; `quiet` true when its closing neither messages its slot's agent nor starts it. Its UI side adds its
//   buttons (features.js `wait`).
// - `from`, `moved(old)` and `replays`, a Feature converted from data the core kept before: the record's field it was
//   kept in, moved under `plugins` once as `moved` says (`plugin.moved`, which the hub appends as it opens its log),
//   and its Events then, { type: (data, event, { at, slot, by, refuse }) => data }, replayed there until it's moved.
//
// A Feature no longer kept stays here with `change: (data) => data`, so the hub's log still replays its Events.

import tasks from "./feature-tasks.js";
import properties from "./feature-properties.js";
import followerAsks from "./feature-follower-asks.js";
import wake from "./feature-wake.js";
import scripts from "./feature-scripts.js";
import tenets from "./feature-tenets.js";
import templates from "./feature-templates.js";
import runbook from "./feature-runbook.js";
import repoRunbooks from "./feature-repo-runbooks.js";
import rest from "./feature-rest.js";
import prUpdate from "./feature-pr-update.js";
import prReady from "./feature-pr-ready.js";
import scriptRemoval from "./feature-script-removal.js";
import questions from "./feature-questions.js";
import led from "./feature-led.js";
import limit from "./feature-limit.js";
import { declareWait } from "./waits.js";

export const FEATURES = [tasks, properties, followerAsks, wake, scripts, tenets, templates, runbook, repoRunbooks, rest, prUpdate, prReady, questions, scriptRemoval, led, limit];
for (const f of FEATURES) if (f.wait) declareWait(f.wait);

export const featureOf = (name) => FEATURES.find((f) => f.name === name) ?? null;

// The records a Feature keeps its data on, and the field its Events name one by.
export const recordsOf = (f) => f.on ?? "slots";
export const KEY = { slots: "slot", groups: "group", repos: "repo", hub: "hub" };
// Where State keeps each kind of record's Features' data.
export const STORE = { slots: "slots", groups: "groups", repos: "repoPlugins", hub: "hubPlugins" };

// A Feature's refusal: shown as it is, and code 2, as the hub's other refusals.
export { refusal } from "./refusal.js";

// Why `by` (the asking slot, or null for the user) may not `what` on a record whose own agent is `owner` (a slot
// itself, a group's lead) as `writers` allow, or null when it may.
export function refusedFor(writers, by, owner, what, records = "slots") {
  if (writers === "user" && by) return `Only the user can ${what}.`;
  if (writers === "own" && by && records === "repos") return by.split("@")[0] === owner ? null : `An agent can ${what} only for its own repo.`;
  if (writers === "own" && by && by !== owner) return records === "groups" ? `Only the group's lead can ${what}.` : `An agent can ${what} only for its own slot.`;
  return null;
}
