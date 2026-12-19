// Templates, its data side (shared/features.js): every Runbook Template the hub's slots can use, kept on the hub's own
// record as { shipped, yours }, each a map by name (shared/runbook.js has their form): `shipped`, Coordinator's own,
// brought in line with its code as the hub starts; `yours`, the user's, which inherit from them. Only the source a
// slot's tasks are copied from (shared/runbook.js); kept in State so a copy is the same on the hub, in replay and in
// every mod. Pure: loaded by Node and by the mod.

import { library, checkTemplate, withOverride } from "./runbook.js";
import { SHIPPED } from "./runbook-templates.js";

const EMPTY = { shipped: {}, yours: {} };

// The events a Runbook can run on: an issue started in a slot, and an agent started in one.
// The moments a Runbook can be bound to, each adding it to a slot (hub/feature-runbook.js `watcher`): an issue started in
// it, an issue handed to it as a follower, an issue another slot worked on, any new agent, an agent in another's place.
export const EVENTS = ["start", "handed", "taken", "agent", "replaced"];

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
  change: (data, { ship, save, template, remove, apply, op, bind, on }, { at, by, refuse }) => {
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
      // A slot keeps its own copy, so removing a Runbook changes no slot.
      const { [remove]: _gone, ...rest } = data.yours;
      return { ...data, yours: rest };
    }
    if (apply) return yours(apply, withOverride(own(apply), { ...(op ?? refuse("Give the Override to apply.")), by, at }));
    if (bind) return yours(bind, { ...own(bind), on: (on ?? []).filter((e) => EVENTS.includes(e) || refuse(`An event is one of ${EVENTS.join(", ")}.`)) });
    return data;
  },
  writers: "user",
  shipped: (data) => (JSON.stringify(data.shipped) === JSON.stringify(SHIPPED) ? null : { ship: SHIPPED }),
};
