// Each repo's history of landings on a hub: one Change Summary per landing that reached its default branch,
// as its agent wrote it (title, summary, what it built, what was hard), with its slot, issue, method, link and
// commit; numbered from 1, newest last, in the hub's State (changed only by Events on its log). Run by Node, never
// loaded by the mod.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { announce } from "../worker/records.js";
import { hubLog } from "../worker/hub-log.js";

export function changes() {
  const all = (repo) => hubLog().state().changes?.[repo] ?? [];

  // Appends a landing's summary, numbered after the repo's last (holding the log's lock, so no two take a number);
  // says its number.
  function add(repo, entry) {
    const n = hubLog().locked(() => {
      const n = all(repo).length + 1;
      hubLog().append({ type: "change.added", repo, change: { n, at: new Date().toISOString(), ...entry } });
      return n;
    });
    announce();
    return n;
  }

  // The newest `limit` before number `before`, newest first; or with from (and to, else the default branch on
  // origin), those whose commits are in from..to in the repo's checkout, oldest first.
  function read(repo, { before, limit = 20, from, to, checkout, base } = {}) {
    const list = all(repo);
    if (from) {
      let range = [];
      try {
        range = execFileSync("git", ["rev-list", `${from}..${to ?? `origin/${base}`}`], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
      } catch {}
      return list.filter((c) => c.commit && range.some((h) => h.startsWith(c.commit)));
    }
    return list.filter((c) => !before || c.n < before).slice(-limit).reverse();
  }

  return { add, read };
}
