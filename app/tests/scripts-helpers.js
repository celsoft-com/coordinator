// What tests of managed scripts share: a hub with a slot whose worktree holds scripts, each call run on it in order as
// its API runs them, and how to read what came of them.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { scratch, makeHub, node } from "./helpers.js";
import { SLOT } from "./feature-helpers.js";

export const CONTENT = 'console.log("key", process.env.API_KEY, "args", process.argv.slice(2).join(","));\n';
export const CHANGED = 'console.log("v2", process.env.API_KEY);\n';
export const OPTIONAL = '#!/bin/sh\necho "root ${MISE_PROJECT_ROOT:-none} key $API_KEY" ${NEEDED_TOKEN}\n';
export const BIG = 'for (let i = 1; i <= 3000; i++) console.log("row", i, process.env.API_KEY);\n';
export const hash = (c) => createHash("sha256").update(c).digest("hex");

// A hub with repo demo and its slot demo@t1, whose worktree holds tools/show.mjs (CONTENT) and tools/v2.mjs (CHANGED),
// and API_KEY filled; then each call run in order in one process, as the hub's API runs them: ["bus", type,
// body] as demo@t1's agent sends, ["user", args] as the user's mod asks. ["js", code] code run
// there (hubLog and mod given). Says { results, sent (the messages sent), repos (each repo's Features' data), slots
// (each slot's Runbook), home }.
export function run(t, calls) {
  const home = scratch(t);
  makeHub(home);
  const out = node(home, `
    const { mkdirSync, writeFileSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "repos.set", repos: ["org/demo"] });
    (await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t1");
    const tree = homedir() + "/.herdr/worktrees/demo/t1/tools"; mkdirSync(tree, { recursive: true });
    writeFileSync(tree + "/show.mjs", ${JSON.stringify(CONTENT)}); writeFileSync(tree + "/v2.mjs", ${JSON.stringify(CHANGED)}); writeFileSync(tree + "/big.mjs", ${JSON.stringify(BIG)}); writeFileSync(tree + "/opt.sh", ${JSON.stringify(OPTIONAL)});
    (await import(mod + "/worker/secrets-store.js")).change({ API_KEY: "s3cret-value" });
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const go = (args, as, input) => runHere(args, { as, input, methods });
    const results = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)})
      results.push(kind === "js" ? await new (Object.getPrototypeOf(async () => {}).constructor)("hubLog", "mod", "go", c[0])(hubLog, mod, go) : kind === "bus" ? await handle(${JSON.stringify(SLOT)}, c[0], c[1], (args, env, input) => go(args, env.COORD_AS_SLOT, input)) : await go(c[0], null, c[1]));
    const repos = Object.fromEntries(Object.entries(hubLog().state().repoPlugins ?? {}).map(([id, r]) => [id, r.plugins ?? {}]));
    const slots = Object.fromEntries(Object.entries(hubLog().state().slots ?? {}).map(([k, x]) => [k, x.plugins?.runbook ?? null]));
    console.log(JSON.stringify({ results, sent, repos, slots }));`);
  return { ...out, home };
}
export const change = (c) => ["user", ["feature", "scripts", "demo", "--change", JSON.stringify(c)]];
export const answer = (r, i) => {
  assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  return JSON.parse(r.results[i].stdout);
};
export const to = (r, slot) => r.sent.filter((m) => m.to === slot).map((m) => m.message);
export const taskOf = (r, address = "script", slot = SLOT) => r.slots[slot]?.states[address] ?? {};
// Another slot of demo's, and its own ask to run the script show.
export const T2 = ["js", `(await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t2");`];
export const askAs = (slot, body) => ["js", `return (await import(mod + "/hub/bus.js")).handle(${JSON.stringify(slot)}, "script", ${JSON.stringify(body)}, (args, env, input) => go(args, env.COORD_AS_SLOT, input));`];
