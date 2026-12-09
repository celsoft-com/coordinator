// Managed scripts, their data side (shared/features.js; the hub side is hub/feature-scripts.js): a repo's named
// scripts that may run with its Repo Secrets, each kept as { name, approved: { path, hash, content, at }, proposed:
// { path, hash, content, by, at } }, either missing. A script runs with the secrets only while its file hashes to
// what the user approved; a proposal (the hub's, reading the file itself) waits for the user, who approves exactly the
// content they read (its hash) or declines it. The user's alone: no agent can approve, decline or remove one, and no
// bus type changes it. Pure: loaded by Node and by the mod.

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const HASH = /^[0-9a-f]{64}$/;

const without = (items, name) => items.filter((x) => x.name !== name);
const put = (items, item) => (items.some((x) => x.name === item.name) ? items.map((x) => (x.name === item.name ? item : x)) : [...items, item]);

// The managed script `name` of a repo's data, or null.
export const scriptOf = (data, name) => (data?.items ?? []).find((x) => x.name === name) ?? null;

// Each repo secret name a script's content uses, of `names`.
export const usesOf = (content, names) => names.filter((n) => new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`).test(content ?? ""));

export default {
  name: "scripts",
  on: "repos",
  fields: [
    "items.[].name",
    "items.[].approved.path", "items.[].approved.hash", "items.[].approved.content", "items.[].approved.at",
    "items.[].proposed.path", "items.[].proposed.hash", "items.[].proposed.content", "items.[].proposed.by", "items.[].proposed.at",
  ],
  empty: () => ({ items: [] }),
  change: ({ items }, change, { at, refuse }) => {
    const name = change.propose?.name ?? change.approve?.name ?? change.decline ?? change.remove;
    if (typeof name !== "string" || !NAME.test(name)) refuse("A managed script's name is letters, digits, - and _.");
    const was = scriptOf({ items }, name);
    if (change.propose) {
      const { path, hash, content, by } = change.propose;
      if (typeof path !== "string" || !path || path.startsWith("/") || path.split("/").includes("..")) refuse("A managed script's path is a file's in the repo.");
      if (!HASH.test(hash ?? "") || typeof content !== "string") refuse("A proposal carries its content and its hash.");
      if (was?.approved?.path === path && was.approved.hash === hash) return { items: put(items, { name, approved: was.approved }) };
      return { items: put(items, { name, ...(was?.approved ? { approved: was.approved } : {}), proposed: { path, hash, content, by: by ?? null, at } }) };
    }
    if (!was) refuse(`There's no managed script ${name}.`);
    if (change.approve) {
      if (!was.proposed) refuse(`${name} has nothing waiting for review.`);
      if (was.proposed.hash !== change.approve.hash) refuse(`${name} changed since it was shown: read it again.`);
      const { path, hash, content } = was.proposed;
      return { items: put(items, { name, approved: { path, hash, content, at } }) };
    }
    if (change.decline !== undefined) return { items: was.approved ? put(items, { name, approved: was.approved }) : without(items, name) };
    if (change.remove !== undefined) return { items: without(items, name) };
    return refuse("A change proposes, approves, declines or removes a managed script.");
  },
  writers: "user",
};
