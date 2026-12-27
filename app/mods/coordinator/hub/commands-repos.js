// The hub's commands on repos: its list, their settings, secrets and profiles (coord.js main).

import { slotsOfRepo } from "../shared/derive.js";
import { parseSlot, slotName, slotOf } from "../shared/shared.js";
import { hubLog } from "../worker/hub-log.js";
import * as profileStore from "../worker/profiles.js";
import * as repoList from "../worker/repo-list.js";
import * as repoSettings from "../worker/repo-settings.js";
import { USAGE, cwd, fail, failed, flags, io, print } from "../worker/run.js";
import * as store from "../worker/secrets-store.js";
import { attempt } from "../worker/server-link.js";
import { recordOwn } from "./repo-own.js";
import * as work from "./work.js";

async function repo(args) {
  const setting = args[0] === "set";
  const f = flags(setting ? args.slice(1) : args);
  const repo = f.rest[0];
  if (!repo) fail(USAGE, 2);
  try {
    if (setting) {
      const change = { land: f.land, draft_prs: f["draft-prs"] === undefined ? undefined : f["draft-prs"] === "on", catch_up: f["catch-up"], pre_land: f["pre-land"], post_land: f["post-land"], during_land: f["during-land"], during_every: f["during-every"] === undefined ? undefined : Number(f["during-every"]), defaults: f.defaults === undefined ? undefined : f.defaults === "on" };
      if (f.clear) change[f.clear.replace(/-/g, "_")] = null;
      repoSettings.set(repo, change);
    }
    const { checkout, base } = repoSettings.checkoutOf(repo);
    const e = repoSettings.effective(repo, checkout, base);
    if (f.json) print(JSON.stringify({ repo, checkout, base, ...e }, null, 2));
    else for (const k of Object.keys(repoSettings.SETTINGS)) print(`${k}\t${e[k] ?? "(none)"}\t${e.from[k]}`);
  } catch (e) {
    failed(e);
  }
}

async function repos(args) {
  const f = flags(args);
  const [sub, name] = f.rest;
  try {
    // read: every repo's own settings and profiles read again (the hub's server, now and then).
    if (sub === "read") {
      const recorded = recordOwn();
      print(JSON.stringify({ recorded }));
      return;
    }
    // tied: what taking a repo off the list would reach on the machines; rm --decided: taken off as the user decided
    // on that (its slots' spaces closed, its worktrees removed with --remove-worktrees).
    if (sub === "tied") {
      print(JSON.stringify(await work.tied({ repo: (repoList.byName(name) ?? name).split("/").pop() })));
      return;
    }
    if (sub === "rm" && f.decided !== undefined) {
      print(JSON.stringify(await work.removeRepo(repoList.byName(name) ?? name, JSON.parse(f.decided || "{}"), { remove: Boolean(f["remove-worktrees"]) })));
      return;
    }
    const r = sub === "add" ? repoList.add(name, { create: f.create ?? null }) : sub === "rm" ? repoList.remove(name) : { repos: repoList.list() };
    if (sub === "add") recordOwn([r.repo]);
    print(f.json ? JSON.stringify(r, null, 2) : sub ? JSON.stringify(r) : r.repos.join("\n") || "No repos yet.");
  } catch (e) {
    failed(e);
  }
}

// Repo Secrets, on the hub: a repo's names and states (a slot names its repo), never a value; values set or removed
// from the user's app, on input only; and a name an agent's work needs, added empty, the user told only when it has
// no value. Values leave the hub's store only into an approved managed script's process (hub/feature-scripts.js).
async function secrets(args) {
  const f = flags(args);
  const [sub, ...rest] = f.rest;
  try {
    const repoOf = (target) => parseSlot(target)?.repo ?? target;
    const here = slotOf(cwd());
    const mine = io().as() || f.slot || (here && slotName(here.repo, here.group)) || null;
    if (sub === "set") {
      if (io().as()) fail("Only the user sets a secret's value.", 2);
      const repo = repoOf(rest[0]);
      const before = store.view(repo);
      const v = store.change(repo, JSON.parse(io().input() || "{}"));
      // Every slot of the repo told, by name alone, of a secret given a value it lacked or whose value went.
      const { given, removed } = store.difference(before, v);
      const both = (names) => (names.length > 1 ? `the secrets ${names.join(", ")}` : `the secret ${names[0]}`);
      for (const slot of slotsOfRepo(hubLog().state(), repo)) {
        if (given.length) await attempt("send", { from: { name: "the user" }, to: slot, message: `The user gave ${both(given)} of ${repo} a value: a managed script that uses ${given.length > 1 ? "them" : "it"} runs with ${given.length > 1 ? "them" : "it"} now (\`script\`).${profileStore.handlersFor(slot, "secret_given")}` });
        if (removed.length) await attempt("send", { from: { name: "the user" }, to: slot, message: `The user removed the value of ${both(removed)} of ${repo}: a managed script that uses ${removed.length > 1 ? "them" : "it"} runs without ${removed.length > 1 ? "them" : "it"} now.${profileStore.handlersFor(slot, "secret_removed")}` });
      }
      print(f.json ? JSON.stringify(v, null, 2) : "Saved.");
    } else if (sub === "add") {
      const name = rest[0];
      if (!mine) fail("Name the slot (--slot repo@group).", 2);
      const repo = parseSlot(mine).repo;
      const r = store.add(repo, name);
      if (!r.filled) await attempt("send", { from: { slot: mine, address: null }, to: "user", message: `${mine} needs ${name}, a secret of ${repo}: give it a value in Coordinator (the repo's Configure, or the slot's Slot view, Secrets).` });
      print(r.filled ? `${name} has a value already: only a managed script the user approved runs with it (\`script\`).` : r.added ? `Added ${name}; the user was told it needs a value, and every slot of ${repo} is told once it has one.` : `${name} is there already, waiting for its value; the user was reminded, and every slot of ${repo} is told once it has one.`);
    } else {
      const target = sub ?? mine;
      if (!target) fail("Name a repo or a slot (repo@group), or run it in a slot's worktree.", 2);
      const v = store.view(repoOf(target));
      if (f.json) print(JSON.stringify(v, null, 2));
      else for (const k of v.keys) print(`${k.name}\t${k.state}${k.declared ? "" : "\t(not in secrets.tmpl)"}`);
    }
  } catch (e) {
    failed(e);
  }
}

async function profiles(args) {
  const f = flags(args);
  try {
    if (f.rest[0] === "save") {
      let p;
      try {
        p = JSON.parse(f.rest[2] ?? "");
      } catch {
        fail("A profile is JSON: an object with on_for, skills, agent, handlers and actions.", 2);
      }
      print(JSON.stringify(profileStore.save(f.rest[1], p), null, 2));
      return;
    }
    if (f.rest[0] === "delete") {
      print(JSON.stringify(profileStore.save(f.rest[1], null), null, 2));
      return;
    }
    const repo = f.repo;
    const where = repo ? repoSettings.checkoutOf(repo) : {};
    const list = repo ? profileStore.forRepo(repo, where.checkout, where.base) : profileStore.own();
    print(JSON.stringify(f.combined ? profileStore.combine(list) : list, null, 2));
  } catch (e) {
    failed(e);
  }
}

export default { repo, repos, secrets, profiles };
