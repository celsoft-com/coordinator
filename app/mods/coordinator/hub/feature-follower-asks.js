// Follower asks, its hub side (hub/features.js; its data is shared/feature-follower-asks.js, its UI
// feature-follower-asks.js): the user's answer to a lead's ask, or the user bringing a repo in at once. Yes: a slot of
// the repo placed on its lead's branch and moved into the group (groups.js bringIn), and the lead told to give it its
// task. Either way the ask is dropped. Run by Node on the hub, never loaded by the mod.

import { Refusal } from "../worker/refusal.js";
import { hubLog } from "../worker/hub-log.js";
import { bringIn, show } from "../worker/groups.js";
import { handlersFor } from "../worker/profiles.js";

const NAME = "follower-asks";

// { repo, yes } for the group (its id): the group after.
async function answer(group, { repo, yes = true }, { change, send }) {
  if (!repo) throw new Refusal("Name the repo to bring in.", 2);
  const g = show(group);
  const asked = (g.plugins[NAME]?.items ?? []).find((r) => r.repo === repo) ?? null;
  if (!yes && !asked) throw new Refusal(`${g.name}'s lead hasn't asked for ${repo}.`, 2);
  // Brought in first, so a refusal (no lead to follow) leaves the ask for the user.
  const slot = yes ? bringIn(group, repo).slot : null;
  if (asked) await change(NAME, { drop: repo });
  if (g.lead) {
    const on = asked?.issue ?? hubLog().state().slots?.[g.lead]?.issue ?? null;
    await send(g.lead, yes ? `${slot} follows you now${on ? `, on ${on}` : ""}: it starts on your machine; give it its task with message.${handlersFor(g.lead, "follower_added")}` : `The user declined bringing ${repo} into ${g.name}.`);
  }
  return show(group);
}

export default { name: NAME, on: "groups", actions: { answer: { writers: "user", run: answer } } };
