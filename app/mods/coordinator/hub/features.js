// The Features' hub sides (CLAUDE.md, Features as plugins; shared/features.js has their data, features.js their UI):
// each a `hub/feature-<name>.js` module whose default export declares the actions only the hub runs for it, each in a
// process of its own: { name, actions: { <action>: { writers, run(slot, input, { change }) } } }, `writers` as a
// Feature's data says them, `run` given the slot, its input (JSON) and `change(feature, change)`, which changes a
// Feature's data on the slot as `--change` does (told to its agent as that Feature says), and answering what it did
// (JSON). Run by `coord feature <name>
// <slot> --action <action>`, its input on stdin. Run by Node on the hub, never loaded by the mod.

import feedback from "./feature-feedback.js";

export const HUB_FEATURES = [feedback];

export const actionOf = (name, action) => HUB_FEATURES.find((f) => f.name === name)?.actions?.[action] ?? null;
