// Templates, its data side (shared/features.js): every Runbook Template the hub's slots can use, kept on the hub's own
// record as { shipped, yours }, each a map by name (shared/runbook.js has their form): `shipped`, Coordinator's own,
// brought in line with its code as the hub starts; `yours`, the user's, which inherit from them. Kept in State so a
// Runbook resolves the same on the hub, in replay and in every mod. Pure: loaded by Node and by the mod.

import { library, checkTemplate, withOverride, resolve, onRunbook } from "./runbook.js";
import { SHIPPED } from "./runbook-templates.js";

const EMPTY = { shipped: {}, yours: {} };

// The events a Runbook can run on: an issue started in a slot, and an agent started in one.
export const EVENTS = ["start", "agent"];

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
  // `ship` replaces Coordinator's own. The user's own: `save` (a name, its `template`) and `remove` one; `apply` an
  // Override (`op`, shared/runbook.js's form) to one, and `bind` one to the events in `on`, both making the user's own
  // copy of Coordinator's first (inheriting it, so the rest still follows Coordinator's). Each is checked.
  change: (data, { ship, save, template, remove, apply, op, bind, on }, { at, by, refuse, state }) => {
    if (ship) {
      for (const [name, t] of Object.entries(ship)) checkTemplate(name, t);
      return { ...data, shipped: ship };
    }
    const yours = (name, t) => {
      checkTemplate(name, t);
      return { ...data, yours: { ...data.yours, [name]: t } };
    };
    const own = (name) => data.yours?.[name] ?? (data.shipped?.[name] ? { from: name } : refuse(`There's no Runbook ${name}.`));
    if (save) return yours(save, template ?? refuse("Give the Runbook to save."));
    if (remove) {
      if (!data.yours?.[remove]) refuse(`You have no Runbook ${remove}.`);
      const { [remove]: _gone, ...rest } = data.yours;
      // Never one a slot's Runbook still needs: each must resolve without it.
      const lib = library(rest, data.shipped);
      const needing = Object.entries(state?.slots ?? {}).filter(([, r]) => {
        const runbook = r.plugins?.runbook;
        if (!onRunbook(runbook)) return false;
        try {
          resolve(runbook, lib);
          return false;
        } catch {
          return true;
        }
      });
      if (needing.length) refuse(`${remove} is in use by ${needing.map(([slot]) => `${slot}'s`).join(", ")} Runbook, so it can't be removed.`);
      return { ...data, yours: rest };
    }
    if (apply) return yours(apply, withOverride(own(apply), { ...(op ?? refuse("Give the Override to apply.")), by, at }));
    if (bind) return yours(bind, { ...own(bind), on: (on ?? []).filter((e) => EVENTS.includes(e) || refuse(`An event is one of ${EVENTS.join(", ")}.`)) });
    return data;
  },
  writers: "user",
  shipped: (data) => (JSON.stringify(data.shipped) === JSON.stringify(SHIPPED) ? null : { ship: SHIPPED }),
};
