// Script removal, its data side (shared/features.js): a kind of Wait of its own and no data. An agent proposes taking one
// of its repo's managed scripts away (`script_remove`), saying why, and it waits for the user in its slot's Runbook,
// naming the version it was asked of (`version`, when that was approved). They remove exactly that one or decline
// (feature-script-removal.js); it's over once the script is gone, or changed since. Pure: loaded by Node and by the mod.

import { scriptIn } from "./feature-scripts.js";
import { onRunbook, stepsIn } from "./runbook.js";
import { treeOf } from "./feature-runbook.js";
import { keptRunbooks, repoRunbooks } from "./feature-templates.js";
import { repoSettingsOf } from "./derive.js";

export const KIND = "script-removal";
const text = (v) => typeof v === "string" && v.trim() !== "";
const KEYS = ["for", "script", "version", "reason"];

function over(state, slot, x) {
  const { id, item } = scriptIn(state, slot, x.with.script);
  if (!item?.approved) return { note: `The user removed ${id}.` };
  return item.approved.at === x.with.version ? null : { note: `${id} changed since you asked to remove it, so nothing was removed: ask again if it should still go.` };
}

// Whether a task's words or `with` use the script `id`; `bare`: a bare name there is that script's too.
function uses(x, id, bare) {
  const names = (ref) => ref === id || (bare && ref === id.split("/")[1]);
  if (names(x.with?.script) || (x.with?.action === "script" && names(x.with?.name))) return true;
  return new RegExp(`(^|[^\\w/-])${id}(?![\\w/-])`).test(`${x.text ?? ""}\n${JSON.stringify(x.with ?? {})}`);
}

// Every task a Runbook holds, in its items, Lanes and Overrides alike.
function tasksOf(x) {
  if (Array.isArray(x)) return x.flatMap(tasksOf);
  if (!x || typeof x !== "object") return [];
  const { with: _with, ...rest } = x;
  return [...(typeof x.text === "string" || x.with ? [x] : []), ...Object.values(rest).flatMap(tasksOf)];
}

const LANDING = { pre_land: "Before landing", during_land: "During landing", post_land: "After landing" };

// What still uses the repo's approved script: [{ what, where }], each Runbook's task of any scope, each slot's task still
// to finish (never one asking to remove it) and each of the repo's landing scripts it's approved for.
export function usedBy(state, repo, name) {
  const id = `${repo}/${name}`;
  const short = (full) => full.split("/").pop();
  const templates = state?.hubPlugins?.hub?.plugins?.templates ?? {};
  const scopes = [
    ...(state?.repos ?? []).flatMap((full) => {
      const own = short(full) === repo || full === state?.hub?.runbooks_repo;
      return [[keptRunbooks(state, full), short(full), own], [repoRunbooks(state, full), short(full), own]];
    }),
    [templates.yours, "yours", true],
    [templates.shipped, "Coordinator's", true],
  ];
  const runbooks = scopes.flatMap(([map, whose, bare]) =>
    Object.entries(map ?? {}).flatMap(([n, t]) => tasksOf(t).filter((x) => uses(x, id, bare)).map((x) => ({ what: `Runbook ${n} (${whose})`, where: `task ${x.id ?? x.edit ?? "without a name"}` }))));
  const slots = Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const data = r.plugins?.runbook;
    if (!onRunbook(data)) return [];
    return stepsIn(treeOf(data, state, slot).items)
      .filter((x) => !["done", "skipped"].includes(x.state) && x.with?.for !== KIND && uses(x, id, slot.split("@")[0] === repo))
      .map((x) => ({ what: slot, where: `task ${x.address}` }));
  });
  const path = scriptIn(state, `${repo}@`, name).item?.approved?.path;
  const set = repoSettingsOf(state, repo);
  const landing = Object.entries(LANDING).filter(([key]) => path && set[key] === path).map(([, when]) => ({ what: `${repo}'s ${when} script`, where: "would run without secrets" }));
  return [...runbooks, ...slots, ...landing];
}

export default {
  name: "script-removal",
  fields: [],
  empty: () => ({}),
  change: (data) => data,
  writers: "user",
  wait: {
    for: KIND,
    form: `{ for: "${KIND}", script, version, reason } (\`script_remove\`'s own to add: the user's decision on removing a managed script)`,
    check: (w) => ["script", "version", "reason"].every((k) => text(w[k])) && Object.keys(w).every((k) => KEYS.includes(k)),
    says: (x) => `remove the script ${x.with.script}, or keep it`,
    over,
  },
};
