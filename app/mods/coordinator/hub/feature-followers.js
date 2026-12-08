// Followers, a Feature with only a hub side (hub/features.js), keeping no data: a repo brought into a group to follow
// its lead, at once, by the user or by the group's lead (its `follower` bus type): a slot of the repo placed on the
// lead's branch and moved into the group (groups.js bringIn), refused when the group has no lead. Run by Node on the
// hub, never loaded by the mod.

import { Refusal } from "../worker/refusal.js";
import { bringIn } from "../worker/groups.js";
import { handlersFor } from "../worker/profiles.js";

// What the lead does with its new follower: a slot with no issue starts only from `start`, never from a message.
const next = (slot, lead) =>
  `${slot} follows you now: give it work with \`start\`, naming it as the slot (and your machine).${handlersFor(lead, "follower_added")}`;

// { repo } for the group (its id): { slot, group }, and the lead's next step, told to it by message when the user
// brought it in, in the answer when the lead did.
async function bring(group, { repo }, { send, by }) {
  if (!repo) throw new Refusal("Name the repo to bring in.", 2);
  const { group: g, slot } = bringIn(group, repo);
  if (by) return { slot, group: g.id, next: next(slot, g.lead) };
  await send(g.lead, next(slot, g.lead));
  return { slot, group: g.id };
}

export default {
  name: "followers",
  on: "groups",
  actions: { bring: { writers: "own", run: bring } },
  bus: {
    type: "follower",
    action: "bring",
    about: "As your group's lead: brings another repo into the group at once, a slot of it placed on your branch, following you. Answered with its address; give it work with `start`, naming it as the slot.",
    short: "as lead, bring a repo into your group",
    body: { repo: { type: "string", description: "the repo's name" } },
    required: ["repo"],
  },
};
