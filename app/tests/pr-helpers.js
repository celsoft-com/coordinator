// What tests of a slot's landing PR share: a real hub with a repo that lands by PR, a stand-in gh, and the slot's
// Runbook driven call by call, as the hub, the user and its agent would.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { scratch, makeHub, makeRepo, startSlot, json, node, env, sh } from "./helpers.js";
import { SLOT } from "./feature-helpers.js";

export const URL_ = "https://github.com/o/demo/pull/7";
export const OPEN = { state: "OPEN", mergeable: "MERGEABLE" };
export const BEHIND = { ...OPEN, mergeStateStatus: "BEHIND" };
export const CLEAN = { ...OPEN, mergeStateStatus: "CLEAN" };
export const DIRTY = { state: "OPEN", mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" };

// A stand-in gh: a PR's view from ~/.pr.json; its update-branch as ~/.update says ("ok", which leaves the PR up to
// date, "conflict", which leaves it conflicting, or "refused"); its ready, which makes it no draft, unless "refused".
function fakeGh(home) {
  const bin = join(home, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, ".clean.json"), JSON.stringify(CLEAN));
  writeFileSync(join(home, ".dirty.json"), JSON.stringify(DIRTY));
  writeFileSync(join(home, ".pr.json"), JSON.stringify(CLEAN));
  writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$*" >> "$HOME/.gh.log"
case "$*" in
  "pr create"*) echo ${URL_} ;;
  "pr view https://"*) cat "$HOME/.pr.json" ;;
  "pr ready https://"*) [ "$(cat "$HOME/.update")" != refused ] || { echo "GitHub is down" >&2; exit 1; }
    sed 's/"isDraft":true/"isDraft":false/' "$HOME/.pr.json" > "$HOME/.ready.json" && mv "$HOME/.ready.json" "$HOME/.pr.json" ;;
  "pr update-branch"*) case "$(cat "$HOME/.update")" in
    ok) cp "$HOME/.clean.json" "$HOME/.pr.json" ;;
    conflict) cp "$HOME/.dirty.json" "$HOME/.pr.json"; echo "conflicts" >&2; exit 1 ;;
    *) echo "GitHub is down" >&2; exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(bin, "gh"), 0o755);
  return { PATH: `${bin}:${env(home).PATH}` };
}

// demo@t1, its work committed in a repo that lands by PR, on a free issue; then each call in order, in one process as
// the hub runs them: ["land"] the land Runbook taken to its PR open, go waiting on it; ["open"] the landing alone, no
// Runbook; ["pr", view, update] what gh answers from now; ["look"] the minute's look at the landings, then one look of
// each watcher; ["update"] the user's Update PR (what its button and the console run), ["ready"] their Mark ready;
// ["bus", type, body] the agent's; ["sh", script] a script in the slot's worktree; ["js", code]. `settings`: the user's
// own settings for the repo, as `coord repo set` takes them. Every change the hub asks for in a process of its own is made as that process would. Says { results,
// after (the slot's tasks as they stand after each call), sent (to demo@t1), gh }.
export function drive(t, calls, settings = []) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  if (settings.length) json(home, ["repo", "set", "demo", ...settings]);
  json(home, ["issue", "new", "t1", "Work", "--repos", "demo"]);
  json(home, ["issue", "leash", "demo#t1", "free"]);
  const w = startSlot(home, "demo", "t1");
  sh(home, "echo work > work.txt && git add work.txt && git commit -qm work", w);
  const path = fakeGh(home);
  const out = node(home, `
    const { execFileSync } = await import("node:child_process");
    const { writeFileSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const { treeOf } = await import(mod + "/shared/feature-runbook.js");
    const { onRunbook } = await import(mod + "/shared/runbook.js");
    const runbook = await import(mod + "/hub/feature-runbook.js");
    const pr = await import(mod + "/hub/feature-pr-update.js");
    const slot = ${JSON.stringify(SLOT)};
    const sent = [];
    const methods = { send: (m) => (sent.push({ to: m.to, message: m.message, step: m.step }), { state: "delivered" }) };
    const go = (args, as = null, input) => runHere(args, { as, input, methods });
    const bus = (type, body) => handle(slot, type, body, (args, env, input) => go(args, env.COORD_AS_SLOT, input));
    const launched = [], asked = [];
    runbook.setLaunch((s, address) => launched.push([s, address]));
    pr.setAsk((s, change) => asked.push([s, change]));
    const { HUB_FEATURES } = await import(mod + "/hub/features.js");
    const watchers = [runbook.watcher((s, change) => asked.push([s, change])), ...HUB_FEATURES.filter((f) => ["pr-update", "pr-ready"].includes(f.name)).map((f) => f.watchAgents())];
    let now = 0;
    // What processes of their own were started for, done until nothing more is.
    const settle = async () => {
      while (launched.length || asked.length) {
        for (const [s, change] of asked.splice(0)) {
          const r = await go(["feature", "runbook", s, "--change", JSON.stringify(change)]);
          if (r.code) throw new Error(JSON.stringify([change, r]));
        }
        for (const [s, address] of launched.splice(0)) await go(["feature", "runbook", s, "--action", "run"], null, JSON.stringify({ address }));
      }
    };
    const tasks = () => {
      const s = hubLog().state(), r = s.slots[slot]?.plugins?.runbook;
      const flat = (items) => items.flatMap((x) => x.items ? flat(x.items) : x.lanes ? flat(x.lanes) : [{ address: x.address, kind: x.kind, for: x.with?.for ?? null, url: x.with?.url ?? null, state: x.state ?? null, text: x.text, note: x.note ?? null, waiting: x.waiting ?? null }]);
      return onRunbook(r) ? flat(treeOf(r, s, slot).items) : [];
    };
    const results = [], after = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)}) {
      let r = null;
      if (kind === "land") {
        await go(["feature", "runbook", slot, "--change", JSON.stringify({ use: "land", for: "demo#t1" })]);
        r = await bus("step", { close: true, result: "Adds work.txt." });
      } else if (kind === "open") r = await go(["land", "--summary", "Adds work.txt."], slot);
      else if (kind === "pr") {
        writeFileSync(homedir() + "/.pr.json", JSON.stringify(c[0]));
        if (c[1]) writeFileSync(homedir() + "/.update", c[1]);
      } else if (kind === "look") {
        r = await go(["landings", "watch"]);
        await settle();
        for (const watch of watchers) watch({ state: hubLog().state(), now: (now += 120000) });
      } else if (kind === "update") r = await go(["land", "update", slot, "--json"]);
      else if (kind === "ready") r = await go(["land", "ready", slot, "--json"]);
      else if (kind === "sh") r = execFileSync("sh", ["-c", c[0]], { cwd: ${JSON.stringify(w)}, encoding: "utf8" }).trim();
      else if (kind === "bus") r = await bus(c[0], c[1]);
      else r = await new (Object.getPrototypeOf(async () => {}).constructor)("hubLog", "mod", c[0])(hubLog, mod);
      await settle();
      results.push(r);
      after.push(tasks());
    }
    console.log(JSON.stringify({ results, after, sent: sent.filter((m) => m.to === slot).map((m) => m.message), step: sent.findLast((m) => m.to === slot && m.step)?.step }));`, path);
  return { ...out, gh: sh(home, "cat .gh.log", home) };
}

export const updates = (tasks) => tasks.filter((x) => x.for === "pr-update");
export const at = (tasks, address) => tasks.find((x) => x.address === address);
export const waitsOnPr = (tasks, why) => assert.deepEqual([at(tasks, "land/go").state, at(tasks, "land/go").waiting], ["running", { landing: true }], why);
