// Follower asks, no longer kept (shared/features.js): a group's lead asked the user to bring another repo into the
// group, kept on the group as { items: [{ repo, by, issue, at }] } until the user answered. A lead now brings one in
// at once (hub/feature-followers.js), so nothing asks; this stays only so the hub's log replays its Events. Pure:
// loaded by Node and by the mod.

export default {
  name: "follower-asks",
  on: "groups",
  fields: ["items.[].repo", "items.[].by", "items.[].issue", "items.[].at"],
  references: [
    { at: "items.[].repo", to: "repo", remove: "items.[]" },
    { at: "items.[].by", to: "slot", remove: "items.[]" },
    { at: "items.[].issue", to: "issue" },
  ],
  empty: () => ({ items: [] }),
  change: (data) => data,
  writers: "user",
  // Kept as the group's `follower_requests` before Follower asks was a Feature, changed whole by `group.saved`.
  from: "follower_requests",
  moved: (items) => ({ items }),
};
