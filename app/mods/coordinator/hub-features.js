// A Feature's data on a slot, as the mod changes it on the hub (shared/features.js): the Feature's data after it, and
// what it did comes back as State's Events.

import { coordJson } from "./install.js";

export const changeFeature = (name, slot, change) => coordJson(["feature", name, slot, "--change", JSON.stringify(change)]);

// One of a Feature's hub side's actions (hub/features.js) run for the slot with its input: what it did.
export const featureAction = (name, slot, action, input, options = {}) => coordJson(["feature", name, slot, "--action", action], { ...options, input: JSON.stringify(input) });
