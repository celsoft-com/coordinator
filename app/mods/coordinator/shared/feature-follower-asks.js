// Follower asks, its data side (shared/features.js): a group's lead asking the user to bring another repo into the
// group, its slot following the lead on the issue the lead works on, kept on the group as { items: [{ repo, by, issue,
// at }] } until the user answers (hub/feature-follower-asks.js). Pure: loaded by Node and by the mod.

import { groupOf } from "./derive.js";

const EMPTY = { items: [] };

const without = (items, repo) => items.filter((x) => x.repo !== repo);

export default {
  name: "follower-asks",
  on: "groups",
  fields: ["items.[].repo", "items.[].by", "items.[].issue", "items.[].at"],
  // An ask goes with its repo or the lead that asked; the issue it asked on is only cleared.
  references: [
    { at: "items.[].repo", to: "repo", remove: "items.[]" },
    { at: "items.[].by", to: "slot", remove: "items.[]" },
    { at: "items.[].issue", to: "issue" },
  ],
  empty: () => EMPTY,
  // { repo }: the lead's ask, replacing any for that repo; { drop: repo }: the ask answered.
  change: ({ items }, { repo, drop }, { at, group, by, record, state, refuse }) => {
    if (drop) return { items: without(items, drop) };
    if (!repo) refuse("Name the repo to bring in.");
    const name = record.name ?? group;
    if (!record.lead || by !== record.lead) refuse(`Only ${name}'s lead asks for followers${record.lead ? `: ${record.lead}` : ", and it has none"}.`);
    if (groupOf(state, group)?.slots.some((x) => x.repo === repo)) refuse(`${repo} is in ${name} already.`);
    const issue = state.slots?.[by]?.issue ?? null;
    return { items: [...without(items, repo), { repo, by, at, ...(issue ? { issue } : {}) }] };
  },
  writers: "own",
  tell: ({ repo }, before, after, { record }) => {
    const ask = repo && after.items.find((x) => x.repo === repo);
    return ask ? `${ask.by} asks to bring ${repo} into the group ${record.name} as its follower: answer in Coordinator.` : null;
  },
  bus: {
    type: "follower",
    about: "As your group's lead: asks the user to bring another repo into it, its slot following you on your machine, on the issue you work on.",
    short: "as lead, ask to bring a repo into your group",
    body: { repo: { type: "string", description: "the repo's name" } },
    required: ["repo"],
  },
  // Kept as the group's `follower_requests` before Follower asks was a Feature, changed whole by `group.saved`.
  from: "follower_requests",
  moved: (items) => ({ items }),
};
