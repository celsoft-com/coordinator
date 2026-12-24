// The hub's commands on the machines under it and their worktrees (coord.js main).

import { giveAll } from "../worker/accounts.js";
import { hubSettings } from "../worker/hub-settings.js";
import * as machines from "../worker/machines.js";
import { USAGE, fail, failed, flags, io, print } from "../worker/run.js";
import { kept, say } from "./sending.js";
import * as work from "./work.js";

// The machines under this hub (machines.js).
async function machine(args) {
  if (args[0] === "relogin") return relogin(args);
  const f = flags(args);
  const [sub, name, target] = f.rest;
  try {
    let r;
    if (sub === "add") {
      if (!name || !target) fail(USAGE, 2);
      r = await machines.add(name, target, io().input());
      // The hub's GitHub accounts go with it, so its agents can clone, push and open PRs from the start.
      const dev = hubSettings().development ?? "~/Development";
      try {
        r = { ...r, github: (await giveAll([name], machines.coordOn, dev))[name] };
      } catch (e) {
        r = { ...r, github: { error: e.message } };
      }
      // What it lacks, checked there at once.
      r = { ...r, check: await work.check(name) };
    } else if (sub === "update") r = name ? { [name]: await machines.update(name) } : await machines.updateAll();
    // check: what the machine (one agents run on, or the hub's own) lacks, into State; trust: Claude's folder trust
    // written there, then checked again.
    else if (sub === "check") r = name ? await work.check(name) : fail(USAGE, 2);
    else if (sub === "trust") r = name ? await work.trust(name) : fail(USAGE, 2);
    // install: Node installed there as its check says to, on the user's click, then checked again and coord brought on.
    else if (sub === "install") r = name ? await work.installNode(name) : fail(USAGE, 2);
    else if (sub === "tied") r = name ? await work.tied({ machine: name }) : fail(USAGE, 2);
    // rm --decided: as the user decided on what tied said (its slots' spaces closed, its worktrees removed with
    // --remove-worktrees, the hub's key taken off it).
    else if (sub === "rm" && f.decided !== undefined) r = await work.removeMachine(name, JSON.parse(f.decided || "{}"), { remove: Boolean(f["remove-worktrees"]) });
    else if (sub === "rm") r = name ? await machines.remove(name) : fail(USAGE, 2);
    else r = { machines: await machines.list() };
    print(JSON.stringify(r, null, f.json ? 2 : 0));
  } catch (e) {
    failed(e);
  }
}

// A machine whose herdr-core runs in a macOS login that has ended, in a process the hub's server (or a start there)
// starts: its core restarted from the hub's SSH login (unless --carry names the terminals a start already left
// behind), then its agents carried onto the new login; the user told only of what's left for them: an agent not
// carried on, terminals still in the old login, or a failure.
async function relogin(args) {
  const f = flags(args.slice(1));
  const name = f.rest[0];
  if (!name) fail("coord machine relogin <machine> [--carry <address,...>]", 2);
  const tell = (message) => say("user", message);
  try {
    const r = await work.relogin(name, { kept: kept(), carry: f.carry ? String(f.carry).split(",").filter(Boolean) : null });
    if (r.missed.length || r.shells.length)
      await tell([`herdr-core on ${name} was running in a macOS login that had ended, so its agents couldn't look up your user or reach the keychain. The hub restarted it from its SSH login.`,
        ...(r.missed.length ? [`Not carried onto it: ${r.missed.join("; ")}.`] : []),
        ...(r.shells.length ? [`Other terminals there still run in the old login: ${r.shells.join(", ")}; close them when you can.`] : [])].join(" "));
    print(JSON.stringify(r));
  } catch (e) {
    await tell(`herdr-core on ${name} is running in a macOS login that has ended, so its agents can't look up your user, and the hub couldn't restart it: ${e.message}`);
    failed(e);
  }
}

// On the hub: the worktrees of its repos on each machine agents run on (or the one named), read into State.
async function worktrees(args) {
  const f = flags(args);
  if (f.rest[0] === "read") print(JSON.stringify(await work.readWorktrees(f.rest[1] ?? null)));
  else fail(USAGE, 2);
}

// On the hub: one worktree on machine --on taken on as a slot of group --group (else one named for its branch), deleted (over what --shown said it would lose, its
// branch too unless --keep-branch), its state, or what a folder there is.
async function worktree(args) {
  const f = flags(args);
  const [sub, path] = f.rest;
  if (f.on === undefined || !path) fail(`coord worktree ${sub ?? "take|delete|state|what"} <path> --on <machine>`, 2);
  try {
    let r;
    if (sub === "take") r = await work.take(f.on, path, f.group ?? null);
    else if (sub === "delete") r = await work.deleteWorktree(f.on, path, f.shown ? JSON.parse(f.shown) : {}, { keepBranch: Boolean(f["keep-branch"]) });
    else if (sub === "state") r = await work.worktreeState(f.on, path);
    else if (sub === "what") r = await work.whatIs(f.on, path);
    else fail(USAGE, 2);
    print(JSON.stringify(r));
  } catch (e) {
    failed(e);
  }
}

export default { machine, worktrees, worktree };
