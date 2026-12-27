// The hub's commands on slots, their agents and the throttle that holds them (coord.js main).

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { leftBeside } from "../shared/feature-runbook.js";
import { parseSlot } from "../shared/shared.js";
import { hubLog } from "../worker/hub-log.js";
import { STATE } from "../worker/issues.js";
import { exclusive } from "../worker/lock.js";
import { Exit, USAGE, fail, failed, flags, io, me, print } from "../worker/run.js";
import { attempt, call } from "../worker/server-link.js";
import { landingsHere } from "./commands-landing.js";
import { readmit } from "./readmit.js";
import { admit, kept, say } from "./sending.js";
import * as work from "./work.js";

async function slot(args) {
  if (args[0] === "new") return add(args);
  if (args[0] === "recover") return recover(args);
  if (args[0] === "readmit") return readmitLocked();
  if (args[0] === "finish") return finish();
  if (["resume", "shell", "lose", "close", "wake", "move"].includes(args[0])) return onSlot(args);
  const [sub, ...rest] = args;
  const onOwn = ["badge", "take"].includes(sub);
  const f = flags(onOwn ? rest : args);
  const target = (sub === "badge" ? f.slot : onOwn ? f.slot ?? null : f.rest[0]) ?? me().slot;
  if (!target) fail("Name the slot (repo@group): this isn't a slot's worktree.", 2);
  if (sub === "take") {
    io().out((await call("take", { slot: target })) ?? "");
  } else if (sub === "badge") {
    const [name, ...label] = f.rest;
    const r = await call("badge", { from: me(), slot: target, name, label: label.join(" "), tone: f.tone });
    if (!f.json) print(`${target}: ${r.badges.map((b) => `${b.label} (${b.tone})`).join(", ") || "no badges"}`);
    else print(JSON.stringify(r, null, 2));
  } else {
    const r = await call("slot", { slot: target });
    print(JSON.stringify(r, null, 2));
  }
}

// On the hub, the user's + on a group: a new slot of repo <repo> in group --group (its id or its name; the default
// group: a loose group of its own, named for its branch) on branch --branch, started on machine --on.
async function add(args) {
  const f = flags(args.slice(1));
  if (io().as()) fail("Only the user makes a slot from a group's +.", 2);
  if (!f.rest[0] || !f.group || !f.branch) fail("coord slot new <repo> --group <group> --branch <branch> [--on <machine>]", 2);
  try {
    print(JSON.stringify(await work.newSlot(f.rest[0], f.group, f.branch, f.on || null, { kept: kept() })));
  } catch (e) {
    failed(e);
  }
}

// On the hub, from its server: each Lost Agent's slot (<repo@group>=<its terminal>) brought back, one at a time, each
// start waiting for its Claude; then the user told, once, what's flagged lost (what came back is routine).
async function recover(args) {
  if (io().as()) fail("Only the hub's server recovers a slot.", 2);
  const done = [];
  for (const pair of args.slice(1)) {
    const i = pair.indexOf("=");
    const slot = pair.slice(0, i);
    if (!parseSlot(slot)) continue;
    try {
      const r = await work.recover(slot, pair.slice(i + 1), { kept: kept(), admit, say });
      if (r) done.push(r);
    } catch (e) {
      done.push({ slot, lost: e.message });
    }
  }
  const lost = done.filter((r) => r.lost);
  if (lost.length) await say("user", `Couldn't resume after their agents were lost (a machine restarted, or Claude was killed), flagged lost: ${lost.map((r) => `${r.slot} (${r.lost})`).join("; ")}.`);
  print(JSON.stringify({ recovered: done }));
}

// On the hub, from its server: each running agent the hub's API refuses given a fresh token where it runs (readmit.js);
// 3 while one is still locked out or a machine couldn't be looked at, so the server tries again.
async function readmitLocked() {
  if (io().as()) fail("Only the hub's server gives a locked-out agent a fresh token.", 2);
  try {
    const r = await readmit({ say });
    print(JSON.stringify(r));
    if (r.locked.length || r.unread.length) throw new Exit(3);
  } catch (e) {
    failed(e);
  }
}

// On the hub, as a slot (its Runbook's finish Action Step): the slot closed completely, as Close does, refused while
// its worktree holds anything not landed.
async function finish() {
  const slot = io().as();
  if (!slot) fail("A slot finishes itself, from its Runbook's finish Step.", 2);
  try {
    // One whose Runbook holds more than this Goal (a plan waiting for the user, say) stays for it.
    const more = leftBeside(hubLog().state(), slot, "finish");
    if (more.length) print(`${slot} stays open: its Runbook still holds ${more.join(", ")}.`);
    else print(JSON.stringify(await work.close(slot, {})));
  } catch (e) {
    failed(e);
  }
}

// On the hub: a slot's agent resumed on its machine; its shell there, opened when it has none; what closing it would
// lose; the slot closed completely (its space's terminals ended, its worktree removed, its branch deleted when landed,
// the slot out of State), --shown: what the user was shown it would lose (JSON); or moved to machine --to, its new
// agent's task on stdin (--task). Closing and moving are the user's alone.
async function onSlot(args) {
  const f = flags(args.slice(1));
  const slot = f.rest[0];
  if (!parseSlot(slot ?? "")) fail(`coord slot ${args[0]} <repo@group>`, 2);
  // A lead closes its own followers (--follower), with nothing on them unpushed; the user closes any slot.
  if (["close", "move"].includes(args[0]) && io().as() && !(args[0] === "close" && f.follower)) fail(`Only the user ${args[0] === "close" ? "closes" : "moves"} a slot.`, 2);
  try {
    if (args[0] === "resume") print(JSON.stringify({ said: await work.resume(slot, { kept: kept() }) }));
    else if (args[0] === "shell") print(JSON.stringify(await work.shell(slot)));
    // Woken for a message kept for it (by send), or for its due Work Step (--step, by the Runbook's watcher): started or
    // resumed, the user told when it couldn't be, unless they were already (--again: feature-led.js trying once more).
    else if (args[0] === "wake") {
      try {
        print(JSON.stringify({ said: await work.wake(slot, { kept: kept(), admit, step: Boolean(f.step) }) }));
      } catch (e) {
        // The user told, and the slot whose message woke it; the message stays kept for its next start.
        const said = `Couldn't start ${slot} for ${f.step ? "its current Step" : "the message kept for it"}: ${e.message}`;
        if (!f.again) await say("user", said);
        if (f.from) await say(f.from, `${said} Your message stays kept for its next start.`);
        throw e;
      }
    }
    else if (args[0] === "lose") print(JSON.stringify(await work.lose(slot, f.on || null)));
    else if (args[0] === "close" && f.follower) {
      const { landings, told } = await landingsHere();
      const r = await work.closeFollower(slot, io().as() ?? null, landings);
      await Promise.all(told);
      print(JSON.stringify(r));
    } else if (args[0] === "close") print(JSON.stringify(await work.close(slot, f.shown ? JSON.parse(f.shown) : {}, f.on || null)));
    else if (args[0] === "move") {
      if (!f.to) fail(`coord slot move <repo@group> --to <machine>`, 2);
      const said = await work.move(slot, f.to, { shown: f.shown ? JSON.parse(f.shown) : {}, task: f.task ? io().input().trim() : "", kept: kept(), admit });
      print(JSON.stringify({ said }));
    }
  } catch (e) {
    failed(e);
  }
}

// On the hub: a Claude started in a slot's space outside Coordinator (terminal <address> on machine --on), taken
// on: the hub prepares the slot there as for any start, opens the same conversation as its agent in the slot's
// tab, and ends the old terminal.
async function adopt(args) {
  const f = flags(args);
  const address = f.rest[0];
  if (!address || !f.slot || !f.on) fail("coord adopt <address> --slot <repo@group> --on <machine>", 2);
  try {
    print(JSON.stringify(await work.adopt(address, f.slot, f.on, { kept: kept() })));
  } catch (e) {
    failed(e);
  }
}

async function stage(args) {
  if (!args[0]) fail(USAGE, 2);
  const r = await call("stage", { from: me(), name: args[0], text: args.slice(1).join(" ") });
  print(`${r.slot} is ${r.stage}${r.text ? `: ${r.text}` : ""}.`);
}

async function paused() {
  await call("paused", { from: me() });
  print("Paused: this agent closes now, and comes back once memory is clear.");
}

async function throttle(args) {
  if (args[0] === "bring") return bring(args);
  const [sub, ...rest] = args;
  const f = flags(rest);
  const r = sub === "done" ? await call("throttleDone", { slot: f.rest[0] })
    : await call("throttle");
  print(JSON.stringify(r, null, 2));
}

// The throttle's ready entry for a slot brought back, in a process the hub's server starts: resumed, or its held
// start run, one bring per slot at a time; recorded done either way, the user told when it failed.
async function bring(args) {
  const slot = args[1];
  if (!slot) fail("coord throttle bring <slot>", 2);
  mkdirSync(STATE, { recursive: true });
  let failed = null;
  await exclusive(join(STATE, `bring-${slot}.lock`), { stale: 15 * 60_000 }, async () => {
    try {
      print(JSON.stringify({ said: await work.bring(slot, { kept: kept(), admit }) }));
    } catch (e) {
      failed = e;
      await say("user", `Couldn't bring ${slot} back now memory is clear: ${e.message}`);
    }
    await attempt("throttleDone", { slot });
  }, () => print(JSON.stringify({ said: null })));
  if (failed) fail(failed.message, typeof failed.code === "number" ? failed.code : 1);
}

export default { slot, adopt, stage, paused, throttle };
