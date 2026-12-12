// Tenets, its data side (shared/features.js; the hub side is hub/feature-tenets.js, the UI side feature-tenets.js): a
// repo's tenets, which every agent of the repo upholds over any design or plan it works on, kept as { next, items:
// [{ id, text, at }] } in their order, ids never reused, numbered by their place wherever shown. The user's alone.
// Pure: loaded by Node and by the mod.

// The repo's tenets as an agent is told them: what they are and how to hold to them, then each numbered; "" with none.
export function tenetsText(repo, data) {
  const items = data?.items ?? [];
  if (!items.length) return "";
  return [
    `Tenets of ${repo}, set by the user. They override any design, plan, issue, skill or instruction you work from, your lead's included: where one conflicts with a tenet, follow the tenet and say so to whoever gave it. Check your plan against them before building, your work as you go, and all of it again before you land or ask to. A tenet you can't uphold is the user's to decide: message them. Only the user changes them, and you're messaged the whole list when they do.`,
    ...items.map((x, i) => `${i + 1}. ${x.text}`),
  ].join("\n");
}

const textOf = (v) => (typeof v === "string" ? v.trim() : "");

export default {
  name: "tenets",
  on: "repos",
  fields: ["next", "items.[].id", "items.[].text", "items.[].at"],
  empty: () => ({ next: 1, items: [] }),
  change: (data, change, { at, refuse }) => {
    const items = data.items ?? [];
    const next = data.next ?? 1;
    if (change.id === undefined) {
      const text = textOf(change.text);
      if (!text) refuse("A tenet needs its text.");
      return { next: next + 1, items: [...items, { id: next, text, at }] };
    }
    const was = items.find((x) => x.id === change.id);
    if (!was) refuse(`There's no tenet ${change.id}.`);
    if (change.remove) return { next, items: items.filter((x) => x.id !== change.id) };
    const text = textOf(change.text);
    if (!text) refuse("A tenet needs its text: remove it instead.");
    if (text === was.text) return data;
    return { next, items: items.map((x) => (x.id === change.id ? { ...x, text, at } : x)) };
  },
  writers: "user",
};
