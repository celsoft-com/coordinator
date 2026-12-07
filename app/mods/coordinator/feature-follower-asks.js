// Follower asks, its UI side (features.js; its data is shared/feature-follower-asks.js, its hub side
// hub/feature-follower-asks.js): each ask of a group's lead, with Approve and Decline, in the group's dialog and in the
// popup of the issue the lead asked on.

import { button } from "./ui-controls.js";
import { callout } from "./ui.js";
import { featureAction } from "./hub-features.js";
import { post } from "./notices.js";

const NAME = "follower-asks";

const answer = (group, repo, yes) => featureAction(NAME, group.id, "answer", { repo, yes });

// The asks of `group` (as derive.js groupOf gives it), as callouts: in the issue popup (`issue` given) only those on
// that issue or on none; `act(cx, what, work)` and `busy` are the host's.
function groupCallouts(t, group, { issue = null, act, busy = null }) {
  const asks = group.plugins?.[NAME]?.items ?? [];
  if (!issue)
    return asks.map((r, n) => callout(t, `gd-follow-${n}`, `${r.by} asks to bring ${r.repo} in, following it${r.issue ? ` on ${r.issue}` : ""}.`, [
      button(t, `gd-follow-no-${n}`, "Decline", (cx) => act(cx, "follower", () => answer(group, r.repo, false))),
      button(t, `gd-follow-yes-${n}`, "Approve", (cx) => act(cx, "follower", () => answer(group, r.repo, true)), { kind: "primary" }),
    ]));
  return asks.filter((r) => !r.issue || r.issue === issue.id).map((r, n) => callout(t, `iv-follow-${n}`, `${r.by} asks to bring ${r.repo} into ${group.name}, following its lead.`, [
    button(t, `iv-follow-no-${n}`, "Decline", (cx) => act(cx, "follower", () => answer(group, r.repo, false))),
    button(t, `iv-follow-yes-${n}`, busy === "follower" ? "Starting…" : "Approve", (cx) => act(cx, "follower", async () => {
      await answer(group, r.repo, true);
      const leadOn = group.slots.find((x) => x.lead)?.machine ?? null;
      post({ title: `${r.repo} follows in ${group.name}`, body: `It starts on ${leadOn ?? "the lead's machine"} once the lead messages it its task.`, level: "info" });
    }), { kind: "primary" }),
  ]));
}

export default { name: NAME, groupCallouts };
