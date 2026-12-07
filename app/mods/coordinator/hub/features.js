// The Features' hub sides (CLAUDE.md, Features as plugins; shared/features.js has their data, features.js their UI):
// each a `hub/feature-<name>.js` module whose default export declares the actions only the hub runs for it, each in a
// process of its own: { name, on?, actions: { <action>: { writers, run(key, input, { change, send }) } } }, `on` the records
// it runs for as a Feature's data says them ("slots", the default, or "groups"), `writers` as a Feature's data says
// them (a group's own agent being its lead), `run` given the record's key (the slot, or the group's id), its input
// (JSON), `change(feature, change)`, which changes a Feature's data on that record as `--change` does (told as that
// Feature says), and `send(to, message)`, a message from whoever runs it, and answering what it did (JSON). Run by `coord feature <name> <slot | group> --action <action>`, its
// input on stdin. Run by Node on the hub, never loaded by the mod.

import feedback from "./feature-feedback.js";
import followerAsks from "./feature-follower-asks.js";

export const HUB_FEATURES = [feedback, followerAsks];

const hubFeatureOf = (name) => HUB_FEATURES.find((f) => f.name === name) ?? null;

export const actionOf = (name, action) => hubFeatureOf(name)?.actions?.[action] ?? null;

// The records a hub side's actions run for.
export const recordsOfHub = (name) => hubFeatureOf(name)?.on ?? "slots";
