// The Features' hub sides (CLAUDE.md, Features as plugins; shared/features.js has their data, features.js their UI):
// each a `hub/feature-<name>.js` module whose default export declares the actions only the hub runs for it, each in a
// process of its own: { name, on?, actions: { <action>: { writers, run(key, input, { change, send }) } } }, `on` the records
// it runs for as a Feature's data says them ("slots", the default, or "groups"), `writers` as a Feature's data says
// them (a group's own agent being its lead), `run` given the record's key (the slot, or the group's id), its input
// (JSON), `change(feature, change)`, which changes a Feature's data on that record as `--change` does (told as that
// Feature says), `send(to, message)`, a message from whoever runs it, and `by`, the agent's slot running it (null for
// the user), and answering what it did (JSON). Run by `coord feature <name> <slot | group> --action <action>`, its
// input on stdin. Optionally `bus`, a bus type for agents running one of its actions for their own slot (or their
// group, `on: "groups"`): `{ type, action, about, short, body, required }`, the body its input (bus.js). Run by Node on
// the hub, never loaded by the mod.

import feedback from "./feature-feedback.js";
import followers from "./feature-followers.js";

export const HUB_FEATURES = [feedback, followers];

const hubFeatureOf = (name) => HUB_FEATURES.find((f) => f.name === name) ?? null;

export const actionOf = (name, action) => hubFeatureOf(name)?.actions?.[action] ?? null;

// The records a hub side's actions run for.
export const recordsOfHub = (name) => hubFeatureOf(name)?.on ?? "slots";
