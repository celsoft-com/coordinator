// Every hub's issues, read with coord on each: the one way the panel and Issues read them.

import { hubs } from "./store.js";
import { checksOf } from "./check.js";
import { coordJson } from "./install.js";
import { machineKey } from "./machine.js";

// What a hub lacks before its issues can be read (Node, or being reachable), from its latest check.
export const lacks = (machine) => (checksOf(machine)?.problems ?? []).filter((p) => p.id === "node" || p.id === "reach");

// { issues: [{ machine, ...issue }], errors: { [machine key]: why } } from every online hub that can answer.
export async function readHubIssues() {
  const issues = [];
  const errors = {};
  for (const h of hubs().filter((h) => h.online && lacks(h.machine).length === 0)) {
    try {
      for (const i of await coordJson(h.machine, ["issue", "ls", "--all"])) issues.push({ machine: h.machine, ...i });
    } catch (e) {
      errors[machineKey(h.machine)] = String(e?.message ?? e);
    }
  }
  return { issues, errors };
}

// One issue on a hub, or null when there's none of that name.
export const showIssue = (machine, slug) => coordJson(machine, ["issue", slug]).catch(() => null);

// Claude's draft of a new issue from what it's about: { track, title, type }.
// Claude may be asked up to three times, a minute each at most.
export const draftIssue = (machine, text) => coordJson(machine, ["issue", "draft", text], { timeout: 200000 });

const fields = ({ title, body, repos, type }) => [
  ...(title !== undefined ? ["--title", title] : []),
  ...(body !== undefined ? ["--body", body] : []),
  ...(repos !== undefined ? ["--repos", repos.join(",")] : []),
  ...(type !== undefined ? ["--type", type] : []),
];

export const createIssue = (machine, slug, { title, ...rest }) => coordJson(machine, ["issue", "new", slug, title, ...fields(rest)]);
export const editIssue = (machine, slug, change) => coordJson(machine, ["issue", "edit", slug, ...fields(change)]);
export const closeIssue = (machine, slug) => coordJson(machine, ["issue", "close", slug]);
export const reopenIssue = (machine, slug) => coordJson(machine, ["issue", "reopen", slug]);
