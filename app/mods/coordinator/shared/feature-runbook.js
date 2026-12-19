// Runbook, its data side (shared/features.js): a slot's Runbook (shared/runbook.js), the Steps of its work, made from
// a Template the Templates Feature keeps and handed to its agent one at a time by the hub side (hub/feature-runbook.js).
// Kept as { template, for (the issue it was made for, when an issue's start made it), held, next, sections, states };
// a slot with none has template null. Pure: loaded by Node and by
// the mod.

import { make, change, resolve, next } from "./runbook.js";
import { libraryOf } from "./feature-templates.js";

const EMPTY = { template: null };

// The Work Step a slot's agent is on, or null.
export const currentOf = (runbook, state) => (runbook?.template ? next(resolve(runbook, libraryOf(state))).running.find((x) => x.kind === "work") ?? null : null);

// What a slot's agent is told of its Runbook: its current Step alone, how to close it, and nothing ahead of it.
export function stepText(runbook, state) {
  if (!runbook?.template) return "Your slot isn't on a Runbook.";
  const tree = resolve(runbook, libraryOf(state));
  const x = next(tree).running.find((s) => s.kind === "work");
  if (x) {
    const options = Object.entries(x.options).map(([name, o]) => `${name}: ${o.value} (of ${o.choices.join(", ")}${o.owner === "user" ? "; the user's to choose" : ""})`);
    return [
      `Your current Step, ${x.address}:`,
      x.text,
      ...(x.skills?.length ? [`Invoke these skills for it first: ${x.skills.join(", ")}.`] : []),
      ...(options.length ? [`Its Options: ${options.join("; ")}.`] : []),
      "Do only this Step. When it's done, send `step` with close true (and a note when there's something to say); the answer gives your next Step.",
    ].join("\n");
  }
  if (next(tree).done) return "Your Runbook is done.";
  if (tree.held) return "Your Runbook waits for the user to approve it: end your turn. You'll be sent your first Step.";
  return "Nothing in your Runbook is yours to do now: end your turn. You'll be sent your next Step.";
}

export default {
  name: "runbook",
  fields: ["template", "for", "held", "next", "sections.**", "states.**"],
  empty: () => EMPTY,
  // `use` starts a Runbook from a Template: the user's any time, an agent's only when it has none running. `close`
  // true closes the agent's current Step. Any other change is the model's (shared/runbook.js `change`), given whole or,
// as the bus sends it, in `change`.
  change: (runbook, asked, { at, by, state, slot, refuse }) => {
    const { change: shaped, ...rest } = asked;
    const c = { ...rest, ...shaped };
    const lib = libraryOf(state);
    if (c.use) {
      if (by && runbook.template && !next(resolve(runbook, lib)).done) refuse(`${slot}'s Runbook isn't done, so only the user can replace it.`);
      return { ...make(c.use, lib), ...(c.for ? { for: c.for } : {}) };
    }
    if (!runbook.template) return Object.keys(c).length ? refuse(`${slot} isn't on a Runbook.`) : runbook;
    const close = c.close === true ? (currentOf(runbook, state)?.address ?? refuse("You have no Step running to close.")) : c.close;
    return change(runbook, { ...c, ...(close ? { close } : {}) }, { at, by, lib });
  },
  writers: "own",
  answer: (runbook, { state, by }) => (by ? stepText(runbook, state) : runbook),
  bus: {
    type: "step",
    about: "Your Runbook: the Steps of your work, handed to you one at a time. No fields: your current Step. close true (with a note when there's something to say): your current Step is done, answered with your next, or with what to do meanwhile. Do only your current Step, never one you weren't given. Shape your Runbook only when your Step needs it, with change, naming Steps by address (such as build, or plan/write): add a Step after one, remove, skip, move or edit one, or choose an Option. Each is refused where its Template doesn't let you; the Steps you added are always yours.",
    short: "your current Step: read or close it",
    body: {
      close: { type: "boolean", description: "true: your current Step is done (optional)" },
      note: { type: "string", description: "with close, what to say about it (optional)" },
      change: { type: "object", description: "a change to your Runbook, by a Step's address: { add: { kind, text }, after }, { remove }, { skip, why }, { move, after }, { edit, step: its new fields }, or { choose, option, value, why } (optional)" },
    },
  },
};
