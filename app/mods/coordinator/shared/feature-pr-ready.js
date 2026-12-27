// Draft landing PRs, its data side (shared/features.js): a kind of Wait of its own and no data. A slot's landing PR that's
// a draft waits for the user's Mark ready, over once it isn't one, whoever saw to it, as the hub's watched landings say
// (landing-waits.js). Quiet: a PR marked ready asks nothing of its agent. Pure: loaded by Node and by the mod.

import { ended, prNumber, watched } from "./landing-waits.js";

export const KIND = "pr-ready";

function over(state, slot, x) {
  const l = watched(state, slot, x.with.url);
  if (!l) return ended(state, slot, x.with.url);
  return l.draft ? null : { note: "The PR is ready for review." };
}

export default {
  name: "pr-ready",
  fields: [],
  empty: () => ({}),
  change: (data) => data,
  writers: "user",
  wait: {
    for: KIND,
    form: `{ for: "${KIND}", url } (the hub's own to add, while the slot's landing PR is a draft)`,
    check: (w) => typeof w.url === "string" && w.url !== "" && Object.keys(w).every((k) => ["for", "url"].includes(k)),
    says: (x) => `mark PR ${prNumber(x.with.url)} ready`,
    quiet: true,
    over,
  },
};
