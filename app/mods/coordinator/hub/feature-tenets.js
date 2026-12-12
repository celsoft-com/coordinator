// Tenets, its hub side (hub/features.js; the data is shared/feature-tenets.js): each running agent of the repo is told
// the whole list as it is now when the user changes it; a slot with no agent gets it in its next start's brief instead
// (start.js), as every start and resume does. No bus type: the agents' tool has no room for one (Claude Code keeps 4,096
// characters of it), and the brief and these messages carry every change. Run by Node on the hub, never loaded by the
// mod.

import { slotsOfRepo } from "../shared/derive.js";
import { tenetsText } from "../shared/feature-tenets.js";
import { handlersFor } from "../worker/profiles.js";

// The user changed the repo's tenets: each slot of it whose agent runs is told the list as it is now.
async function changed(repo, _change, _before, after, { state, send }) {
  const said = after.items?.length
    ? `The user changed ${repo}'s tenets, replacing the list your brief gave you. ${tenetsText(repo, after)}\nCheck your plan and your work against them now.`
    : `The user removed every one of ${repo}'s tenets: ${repo} has none now, whatever your brief listed.`;
  await Promise.all(slotsOfRepo(state, repo).filter((slot) => state.agents?.[slot]).map((slot) => send(slot, `${said}${handlersFor(slot, "tenets_changed")}`)));
}

export default {
  name: "tenets",
  changed,
};
