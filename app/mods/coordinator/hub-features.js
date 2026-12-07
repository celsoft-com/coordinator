// A Feature's data on a slot, as the mod changes it on the hub (shared/features.js): the Feature's data after it, and
// what it did comes back as State's Events.

import { coordJson } from "./install.js";

export const changeFeature = (name, slot, change) => coordJson(["feature", name, slot, "--change", JSON.stringify(change)]);
