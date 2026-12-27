// PR updates, its data side (shared/features.js): a kind of Wait of its own and no data. A slot's landing PR behind its
// base waits for the user's Update PR, over once the PR isn't behind; one that conflicts, in a repo that catches up by
// merging, for their Resolve conflicts (`conflict`), over once they've pressed it or the conflict is gone. Whoever saw to
// it, as the hub's watched landings say (landing-waits.js). Quiet: an updated PR asks nothing of its agent, and a
// conflict's merge reaches it as a Step. Pure: loaded by Node and by the mod.

import { ended, prNumber, watched } from "./landing-waits.js";

export const KIND = "pr-update";

function over(state, slot, x) {
  const { url, conflict } = x.with;
  const l = watched(state, slot, url);
  if (!l) return ended(state, slot, url);
  if (conflict ? l.resolve : l.behind) return null;
  const conflicts = l.told?.conflict;
  if (conflict) return { note: conflicts ? `Its agent merges ${l.base} in.` : `The PR no longer conflicts with ${l.base}.` };
  return { note: conflicts ? `It conflicts with ${l.base}, which has a task of its own.` : `The PR is up to date with ${l.base}.` };
}

export default {
  name: "pr-update",
  fields: [],
  empty: () => ({}),
  change: (data) => data,
  writers: "user",
  wait: {
    for: KIND,
    form: `{ for: "${KIND}", url, conflict? } (the hub's own to add, while the slot's landing PR is behind its base or conflicts with it)`,
    check: (w) => typeof w.url === "string" && w.url !== "" && [undefined, true].includes(w.conflict) && Object.keys(w).every((k) => ["for", "url", "conflict"].includes(k)),
    says: (x) => (x.with.conflict ? `resolve PR ${prNumber(x.with.url)}'s conflicts` : `update PR ${prNumber(x.with.url)}`),
    quiet: true,
    over,
  },
};
