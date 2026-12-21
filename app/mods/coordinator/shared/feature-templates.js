// Templates, its data side (shared/features.js): every Runbook Template the hub's slots can use, kept on the hub's own
// record as { shipped, yours }, each a map by name (shared/runbook.js has their form): `shipped`, Coordinator's own,
// brought in line with its code as the hub starts; `yours`, the user's, which inherit from them. Only the source a
// slot's tasks are copied from (shared/runbook.js); kept in State so a copy is the same on the hub, in replay and in
// every mod. Pure: loaded by Node and by the mod.

import { library, bound, checkTemplate, withOverride } from "./runbook.js";
import { SHIPPED } from "./runbook-templates.js";

const EMPTY = { shipped: {}, yours: {} };

// The moments a Runbook can be bound to, each adding it to a slot: `start`, the default for issues, added for an issue a
// slot takes on (hub/work.js `takeOn`, and an issue added from a repo's issues); `created`, for an issue created from a
// slot (Feedback); `agent`, any new agent, and `replaced`, an agent in another's place (hub/feature-runbook.js `watcher`);
// `lead`, a slot made its group's lead (put next); `error`, an error issue the Error Watcher opened, for its slot
// (hub/watcher.js); `rescue`, a stuck main checkout's issue, in place of start (hub/checkout.js). Bindings to events
// from before (`handed`, `taken`) are kept in State and run on nothing.
export const EVENTS = ["start", "created", "agent", "replaced", "lead", "error", "rescue"];
// The events some Runbook always runs on, in every slot.
export const ALWAYS = ["start", "agent", "error", "rescue"];
// Each event, as "when" says it.
export const WHEN = { start: "a slot takes on an issue", created: "an issue is created from a slot", agent: "an agent starts", replaced: "an agent is replaced", lead: "a slot is made its group's lead", error: "the Error Watcher opens an issue for an error", rescue: "a stuck main checkout's issue starts" };

// A repo's own Runbooks read from its default branch into State (.coordinator/runbooks), by its org/repo or short name.
export const repoRunbooks = (state, repo) => {
  const full = (state?.repos ?? []).find((r) => r === repo || r.split("/").pop() === repo) ?? repo;
  return state?.repoOwn?.[full]?.runbooks ?? null;
};

// A repo's Runbooks kept in State (the Repo Runbooks Feature, shared/feature-repo-runbooks.js), which its agents and
// the user make and change, by its org/repo or short name.
export const keptRunbooks = (state, repo) => state?.repoPlugins?.[String(repo ?? "").split("/").pop()]?.plugins?.["repo-runbooks"]?.runbooks ?? null;

// The Runbooks a repo's slots can use, highest scope first: the repo's kept in State, its own in its default branch,
// the Runbooks repo's (the hub's `runbooks_repo`, for every slot), the user's, Coordinator's; the first two the repo's
// own, whose choice for an event replaces the rest's (shared/runbook.js bound). With no repo, every scope but its own.
export const libraryFor = (state, repo = null) => {
  const t = state?.hubPlugins?.hub?.plugins?.templates ?? EMPTY;
  const shared = state?.hub?.runbooks_repo ? repoRunbooks(state, state.hub.runbooks_repo) : null;
  const lib = library(repo ? keptRunbooks(state, repo) : null, repo ? repoRunbooks(state, repo) : null, shared, t.yours, t.shipped);
  lib.own = 2;
  return lib;
};
// The scopes of libraryFor, by name.
export const SCOPES = { kept: 0, repo: 1, shared: 2, yours: 3, shipped: 4 };

// The Runbooks a slot can use: its repo's (libraryFor).
export const libraryOf = (state, slot = null) => libraryFor(state, slot ? slot.split("@")[0] : null);

// A change to a map of Runbooks by name, shared by every place that keeps one (yours, a repo's): `save` a name, its
// `template`; `remove` one; `apply` an Override (`op`, shared/runbook.js's form) to one; `bind` one to the events in
// `on`. Applying or binding one the map hasn't makes its own copy of the one below of that name first (`below`:
// whether there is one), inheriting it, so the rest still follows it. Each is checked. The new map, or null when the
// change is none of these.
export function changeRunbooks(map = {}, { save, template, remove, apply, op, bind, on }, { at, by, refuse, below, strict = false }) {
  const keep = (name, t) => {
    checkTemplate(name, t, { strict });
    return { ...map, [name]: t };
  };
  const own = (name) => map[name] ?? (below(name) ? { from: name } : refuse(`There's no Runbook ${name}.`));
  if (save) return keep(save, template ?? refuse("Give the Runbook to save."));
  if (remove) {
    if (!map[remove]) refuse(`There's no Runbook ${remove} here.`);
    // A slot keeps its own copy, so removing a Runbook changes no slot.
    const { [remove]: _gone, ...rest } = map;
    return rest;
  }
  if (apply) return keep(apply, withOverride(own(apply), { ...(op ?? refuse("Give the Override to apply.")), by, at }));
  if (bind) return keep(bind, { ...own(bind), on: (on ?? []).filter((e) => EVENTS.includes(e) || refuse(`An event is one of ${EVENTS.join(", ")}.`)) });
  return null;
}

export default {
  name: "templates",
  on: "hub",
  fields: ["shipped.**", "yours.**"],
  empty: () => EMPTY,
  // `ship` replaces Coordinator's own. The user's own: `save` (a name, its `template`) and `remove` one; `apply` an
  // Override (`op`, shared/runbook.js's form) to one, and `bind` one to the events in `on`, both making the user's own
  // copy of Coordinator's first (inheriting it, so the rest still follows Coordinator's). Each is checked.
  change: (data, { ship, save, template, remove, apply, op, bind, on }, { at, by, refuse, strict }) => {
    if (ship) {
      for (const [name, t] of Object.entries(ship)) checkTemplate(name, t, { strict });
      return { ...data, shipped: ship };
    }
    const yours = changeRunbooks(data.yours, { save, template, remove, apply, op, bind, on }, { at, by, refuse, strict, below: (name) => Boolean(data.shipped?.[name]) });
    if (!yours) return data;
    // Every slot's work comes from a Runbook: what runs as an issue or an agent starts is replaced, never turned off.
    for (const ev of ALWAYS) if (bound(library(data.yours, data.shipped), ev).length && !bound(library(yours, data.shipped), ev).length) refuse(`A Runbook always runs when ${WHEN[ev]}: bind another to it first.`);
    return { ...data, yours };
  },
  writers: "user",
  shipped: (data) => (JSON.stringify(data.shipped) === JSON.stringify(SHIPPED) ? null : { ship: SHIPPED }),
};
