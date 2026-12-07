// The Features' data sides (CLAUDE.md, Features as plugins): each a `shared/feature-<name>.js` module whose default
// export declares a Feature's data on a slot's record, kept under `slots.<slot>.plugins.<name>`, which the core keeps
// without knowing any Feature: the schema declares its fields (schema.js), the one Event `plugin.changed` runs its
// change (state.js), the one command `coord feature` checks who may and appends it (coord.js), and its bus type is
// made from it (bus.js). A new Feature is a module listed here and its UI side listed in features.js; nothing else
// changes. Pure: loaded by Node on the hub and machines, and by the mod.
//
// A Feature declares:
// - `name`: its key under `plugins`, lowercase words joined by dashes.
// - `fields`: the paths it keeps under its key, in schema.js's own form (`next`, `items.[].id`); anything else is
//   refused as the hub appends it.
// - `empty()`: its data on a slot that has none yet.
// - `change(data, change, { at, slot, by, refuse })`: its new data from one change (plain JSON, as its UI or bus type
//   sends it) made by `by` (the agent's slot, or null for the user), never touching `data`; `refuse(why)` refuses the
//   change, writing nothing.
// - `writers`: who may change it: "user" (the user, for any slot), "own" (the user, or the slot's own agent) or
//   "agents" (the user, or any agent).
// - `tell(change, before, after)`, optional: what to tell the slot's agent when anyone but that agent changed it, or
//   null for nothing.
// - `bus`, optional: its bus type for agents, changing their own slot's data: `{ type, about, short, body, required }`,
//   the body being the change.
// - `from`, `moved(old)` and `replays`, a Feature converted from data the core kept before: the slot record's field it
//   was kept in, moved under `plugins` once as `moved` says (`plugin.moved`, which the hub appends as it opens its
//   log), and its Events then, { type: (data, event, { at, slot, by, refuse }) => data }, replayed there until it's moved.
//
// A Feature no longer kept stays here with `change: (data) => data`, so the hub's log still replays its Events.

import tasks from "./feature-tasks.js";
import properties from "./feature-properties.js";

export const FEATURES = [tasks, properties];

export const featureOf = (name) => FEATURES.find((f) => f.name === name) ?? null;

// A Feature's refusal: shown as it is, and code 2, as the hub's other refusals.
export const refusal = (why) => Object.assign(new Error(why), { refused: true, code: 2 });

// Why `by` (the asking slot, or null for the user) may not `what` on `slot` as `writers` allow, or null when it may.
export function refusedFor(writers, by, slot, what) {
  if (writers === "user" && by) return `Only the user can ${what}.`;
  if (writers === "own" && by && by !== slot) return `An agent can ${what} only for its own slot.`;
  return null;
}
