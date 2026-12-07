// Properties, its data side (shared/features.js): names and values shown on a slot, each with an optional https link,
// kept as { items: [{ name, value, link, by, at }] } in the order first set. Pure: loaded by Node and by the mod.

const EMPTY = { items: [] };

// A property by its name: replaced in place, added at the end, or taken out (no value).
function put(items, name, item) {
  const at = items.findIndex((x) => x.name === name);
  if (!item) return items.filter((x) => x.name !== name);
  return at >= 0 ? items.map((x, i) => (i === at ? item : x)) : [...items, item];
}

export default {
  name: "properties",
  fields: ["items.[].name", "items.[].value", "items.[].link", "items.[].by", "items.[].at"],
  empty: () => EMPTY,
  change: ({ items }, { name, value, link }, { at, by, refuse }) => {
    const key = typeof name === "string" ? name.trim() : "";
    if (!key) refuse("A property needs a name.");
    if (link && !/^https:\/\//.test(link)) refuse("A property's link is an https URL.");
    const words = typeof value === "string" ? value.trim() : "";
    return { items: put(items, key, words ? { name: key, value: words, ...(link ? { link } : {}), by, at } : null) };
  },
  writers: "own",
  bus: {
    type: "property",
    about: "A name and value shown on your slot (with an optional link); no value clears it.",
    short: "set or clear a value shown on your slot",
    body: {
      name: { type: "string", description: "its name" },
      value: { type: "string", description: "its value (optional)" },
      link: { type: "string", description: "an https link (optional)" },
    },
    required: ["name"],
  },
  // Kept as the slot record's `properties` list before Properties was a Feature, changed by `slot.property`.
  from: "properties",
  moved: (items) => ({ items }),
  replays: { "slot.property": (items, { name, value, link, by, at }) => put(items ?? [], name, value ? { name, value, ...(link ? { link } : {}), by: by ?? null, at } : null) },
};
