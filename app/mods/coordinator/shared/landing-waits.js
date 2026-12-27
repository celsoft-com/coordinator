// What the kinds of Wait on a slot's landing PR share (feature-pr-update.js, feature-pr-ready.js), each naming the PR
// in its `with.url`. Pure: loaded by Node and by the mod.

export const prNumber = (url) => /\/pull\/(\d+)/.exec(url ?? "")?.[1] ?? url;

// The slot's landing on that PR as the hub watches it (State's `landings.<slot>`), or null once it isn't watched.
export const watched = (state, slot, url) => {
  const l = state.landings?.[slot];
  return l?.url === url ? l : null;
};

// How a Wait on a PR no longer watched is over, from the slot's own `landing`: { note }.
export function ended(state, slot, url) {
  const landing = state.slots?.[slot]?.landing;
  if (landing?.url === url && landing.state === "landed") return { note: "The PR merged." };
  if (landing?.url === url && landing.state === "closed") return { note: "The PR was closed without merging." };
  return { note: "The PR isn't this slot's landing any more." };
}
