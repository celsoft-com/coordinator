// Templates, its data side (shared/features.js): every Runbook Template the hub's slots can use, kept on the hub's own
// record as { shipped, yours }, each a map by name (shared/runbook.js has their form): `shipped`, Coordinator's own,
// brought in line with its code as the hub starts; `yours`, the user's, which inherit from them. Kept in State so a
// Runbook resolves the same on the hub, in replay and in every mod. Pure: loaded by Node and by the mod.

import { library, checkTemplate } from "./runbook.js";
import { SHIPPED } from "./runbook-templates.js";

const EMPTY = { shipped: {}, yours: {} };

// The Templates a slot's Runbook resolves from, in State: the user's over Coordinator's.
export const libraryOf = (state) => {
  const t = state?.hubPlugins?.hub?.plugins?.templates ?? EMPTY;
  return library(t.yours, t.shipped);
};

export default {
  name: "templates",
  on: "hub",
  fields: ["shipped.**", "yours.**"],
  empty: () => EMPTY,
  // `ship` replaces Coordinator's own, each checked.
  change: (data, { ship }) => {
    if (!ship) return data;
    for (const [name, t] of Object.entries(ship)) checkTemplate(name, t);
    return { ...data, shipped: ship };
  },
  writers: "user",
  shipped: (data) => (JSON.stringify(data.shipped) === JSON.stringify(SHIPPED) ? null : { ship: SHIPPED }),
};
