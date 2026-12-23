// PR updates, its data side (shared/features.js): a kind of Wait of its own and no data. A slot's landing PR behind its
// base waits for the user's Update PR, over once the PR isn't behind, whoever saw to it, as the hub's watched landings
// say (State's `landings.<slot>`, then the slot's own `landing`). Quiet: an updated PR asks nothing of its agent.
// Pure: loaded by Node and by the mod.

export const KIND = "pr-update";

const numberOf = (url) => /\/pull\/(\d+)/.exec(url ?? "")?.[1] ?? url;

function over(state, slot, x) {
  const url = x.with.url;
  const l = state.landings?.[slot];
  if (l?.url === url) {
    if (l.behind) return null;
    return { note: l.told?.conflict ? `It conflicts with ${l.base}: its agent rebases it.` : `The PR is up to date with ${l.base}.` };
  }
  const landing = state.slots?.[slot]?.landing;
  if (landing?.url === url && landing.state === "landed") return { note: "The PR merged." };
  if (landing?.url === url && landing.state === "closed") return { note: "The PR was closed without merging." };
  return { note: "The PR isn't this slot's landing any more." };
}

export default {
  name: "pr-update",
  fields: [],
  empty: () => ({}),
  change: (data) => data,
  writers: "user",
  wait: {
    for: KIND,
    form: `{ for: "${KIND}", url } (the hub's own to add, while the slot's landing PR is behind its base)`,
    check: (w) => typeof w.url === "string" && w.url !== "" && Object.keys(w).every((k) => ["for", "url"].includes(k)),
    says: (x) => `update PR ${numberOf(x.with.url)}`,
    quiet: true,
    over,
  },
};
