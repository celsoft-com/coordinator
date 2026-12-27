// The hub's commands on repos: its list, their settings, secrets and profiles (coord.js main).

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

// The hub's secrets, one list for every repo: their names and states, never a value; values set or removed, or the one to
// keep of a name's different values picked, from the user's app, a value on input only; and a name an agent's work
// needs, added empty, the user told only when it has no value. Values leave the hub's store only into an approved
// managed script's process (hub/feature-scripts.js) and the check of a push (worker/private-names.js).
async function secrets(args) {
  const f = flags(args);
  const [sub, ...rest] = f.rest;
  try {
    const here = slotOf(cwd());
    const mine = io().as() || f.slot || (here && slotName(here.repo, here.group)) || null;
    if (sub === "set" || sub === "keep") {
      if (io().as()) fail("Only the user sets a secret's value, or picks one.", 2);
      await tellAsked(sub === "set" ? store.change(JSON.parse(io().input() || "{}")) : store.keep(...rest));
      print(f.json ? JSON.stringify(store.view(), null, 2) : "Saved.");
    } else if (sub === "add") {
      const name = rest[0];
      if (!mine) fail("Name the slot (--slot repo@group).", 2);
      const { added, state } = store.add(name, mine);
      const todo = state === "differs" ? "pick which of its values to keep" : "give it a value";
      if (state !== "filled") await attempt("send", { from: { slot: mine, address: null }, to: "user", message: `${mine} needs the secret ${name}: ${todo} in Coordinator (Secrets, in the panel's header).` });
      print(state === "filled" ? `${name} has a value already: only a managed script the user approved that names it runs with it (\`script\`).` : added ? `Added ${name}; the user was told it needs a value, and you're told once it has one.` : `${name} is there already, waiting for the user to ${todo}; they were reminded, and you're told once they have.`);
    } else if (sub) {
      fail(USAGE, 2);
    } else {
      const v = store.view();
      if (f.json) print(JSON.stringify(v, null, 2));
      else for (const k of v.keys) print(`${k.name}\t${k.state}`);
    }
  } catch (e) {
    failed(e);
  }
}

// Each slot that asked for a secret told, by name alone, as it's given a value it lacked or its value goes.
async function tellAsked({ given, removed }) {
  const { slots } = hubLog().state();
  const tell = async (changed, event, says) => {
    for (const slot of new Set(changed.flatMap((c) => c.asked))) {
      if (!slots?.[slot]) continue;
      const names = changed.filter((c) => c.asked.includes(slot)).map((c) => c.name);
      const many = names.length > 1;
      await attempt("send", { from: { name: "the user" }, to: slot, message: `${says(`the secret${many ? "s" : ""} ${names.join(", ")}`, many ? "them" : "it")}${profileStore.handlersFor(slot, event)}` });
    }
  };
  await tell(given, "secret_given", (secrets, it) => `The user gave ${secrets} a value: a managed script that names ${it} runs with ${it} now (\`script\`).`);
  await tell(removed, "secret_removed", (secrets, it) => `The user removed the value of ${secrets}: a managed script that names ${it} runs without ${it} now.`);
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
