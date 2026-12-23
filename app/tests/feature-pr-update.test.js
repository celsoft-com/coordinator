// PR updates in a slot's Runbook (shared/feature-pr-update.js, hub/feature-pr-update.js, feature-pr-update.js): a
// landing PR behind its base puts a task waiting for the user beside the land Step, over once the PR is up to date,
// merged or closed, whoever did it, and one that conflicts gives the agent its rebase as a Step, the land Step waiting
// on the same landing throughout. On a real hub with a PR repo and a stand-in gh; the Slot view under Herdr's fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, json, node, env, sh } from "./helpers.js";
import { slotView, SLOT } from "./feature-helpers.js";
import { find, textOf } from "gpui-kit";

const URL_ = "https://github.com/o/demo/pull/7";
const OPEN = { state: "OPEN", mergeable: "MERGEABLE" };
const BEHIND = { ...OPEN, mergeStateStatus: "BEHIND" };
const CLEAN = { ...OPEN, mergeStateStatus: "CLEAN" };
const DIRTY = { state: "OPEN", mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" };

// A stand-in gh: a PR's view from ~/.pr.json; its update-branch as ~/.update says ("ok", which leaves the PR up to
// date, "conflict", which leaves it conflicting, or "refused").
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
// each watcher; ["update"] the user's Update PR (what its button and the console run); ["bus", type, body] the agent's;
// ["js", code]. Every change the hub asks for in a process of its own is made as that process would. Says { results,
// after (the slot's tasks as they stand after each call), sent (to demo@t1), gh }.
function drive(t, calls) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  json(home, ["issue", "new", "t1", "Work", "--repos", "demo"]);
  json(home, ["issue", "leash", "demo#t1", "free"]);
  const w = startSlot(home, "demo", "t1");
  sh(home, "echo work > work.txt && git add work.txt && git commit -qm work", w);
  const path = fakeGh(home);
  const out = node(home, `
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
    const methods = { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) };
    const go = (args, as = null, input) => runHere(args, { as, input, methods });
    const bus = (type, body) => handle(slot, type, body, (args, env, input) => go(args, env.COORD_AS_SLOT, input));
    const launched = [], asked = [];
    runbook.setLaunch((s, address) => launched.push([s, address]));
    pr.setAsk((s, change) => asked.push([s, change]));
    const watchers = [runbook.watcher((s, change) => asked.push([s, change])), pr.watcher()];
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
      else if (kind === "bus") r = await bus(c[0], c[1]);
      else r = await new (Object.getPrototypeOf(async () => {}).constructor)("hubLog", "mod", c[0])(hubLog, mod);
      await settle();
      results.push(r);
      after.push(tasks());
    }
    console.log(JSON.stringify({ results, after, sent: sent.filter((m) => m.to === slot).map((m) => m.message) }));`, path);
  return { ...out, gh: sh(home, "cat .gh.log", home) };
}

const updates = (tasks) => tasks.filter((x) => x.for === "pr-update");
const at = (tasks, address) => tasks.find((x) => x.address === address);
const waitsOnPr = (tasks, why) => assert.deepEqual([at(tasks, "land/go").state, at(tasks, "land/go").waiting], ["running", { landing: true }], why);

test("a landing PR that falls behind puts one task waiting for the user just before its land Step; the user's Update PR updates it and the task closes, the agent told nothing; behind again, a new one comes", (t) => {
  const r = drive(t, [["land"], ["look"], ["pr", BEHIND, "ok"], ["look"], ["look"], ["update"], ["look"], ["pr", BEHIND, "ok"], ["look"]]);
  waitsOnPr(r.after[0], "the PR is open and go waits on it");
  assert.deepEqual(updates(r.after[1]), [], "a PR up to date asks nothing");
  const told = r.sent.length;
  const [task, ...more] = updates(r.after[3]);
  assert.deepEqual([task.kind, task.state, task.url, more.length], ["wait", "running", URL_, 0]);
  assert.match(task.text, /behind main/);
  const order = r.after[3].map((x) => x.address);
  assert.equal(order.indexOf(task.address), order.indexOf("land/go") - 1, "just above the land Step, in its Goal");
  waitsOnPr(r.after[3], "the land Step goes on waiting on the same landing");
  assert.equal(updates(r.after[4]).length, 1, "never two for one PR");
  assert.equal(r.results[5].code, 0, JSON.stringify(r.results[5]));
  assert.match(r.gh, /pr update-branch https:\/\/github.com\/o\/demo\/pull\/7/);
  assert.equal(updates(r.after[6])[0].state, "done", "closed by itself once the PR isn't behind");
  assert.match(updates(r.after[6])[0].note, /up to date with main/);
  assert.deepEqual(updates(r.after[8]).map((x) => x.state), ["done", "running"], "it fell behind again");
  waitsOnPr(r.after[8], "still the same landing");
  assert.equal(r.sent.length, told, `an update asks nothing of the agent: ${r.sent.slice(told).join("\n")}`);
});

test("a PR that catches up on GitHub, merges or closes closes its task too, saying which", (t) => {
  const caught = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", CLEAN], ["look"]]);
  assert.deepEqual(updates(caught.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(caught.after[4])[0].note, /up to date/);
  const merged = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", { state: "MERGED", mergeCommit: { oid: "abcdef123" } }], ["look"]]);
  assert.deepEqual(updates(merged.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(merged.after[4])[0].note, /merged/);
  assert.equal(at(merged.after[4], "land/go").state, "done", "landed");
  const closed = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", { state: "CLOSED" }], ["look"]]);
  assert.deepEqual(updates(closed.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(closed.after[4])[0].note, /closed/);
});

test("while GitHub works out how a PR stands, its task and its conflict stay as they were", (t) => {
  const r = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", { state: "OPEN", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }], ["look"], ["pr", BEHIND], ["look"]]);
  assert.deepEqual(updates(r.after[4]).map((x) => x.state), ["running"]);
  assert.deepEqual(updates(r.after[6]).map((x) => x.state), ["running"], "still the one task, never a new one");
});

test("an update GitHub refuses leaves the task waiting, and says why", (t) => {
  const r = drive(t, [["land"], ["pr", BEHIND, "refused"], ["look"], ["update"], ["look"]]);
  assert.notEqual(r.results[3].code, 0);
  assert.match(r.results[3].stderr, /GitHub is down/);
  assert.deepEqual(updates(r.after[4]).map((x) => x.state), ["running"]);
});

test("an update that conflicts gives the agent its rebase as a Step, once, the land Step waiting on the same landing: closing it needs no second landing", (t) => {
  const r = drive(t, [["land"], ["pr", BEHIND, "conflict"], ["look"], ["update"], ["look"], ["look"], ["bus", "step", { close: true }]]);
  assert.equal(JSON.parse(r.results[3].stdout).conflict, true);
  const rebase = (tasks) => tasks.filter((x) => x.kind === "work" && /rebase/i.test(x.text));
  assert.deepEqual(rebase(r.after[5]).map((x) => x.state), ["running"], "one Step, though GitHub reports the conflict at each look too");
  assert.match(rebase(r.after[5])[0].text, /origin\/main.*`push`/s);
  assert.ok(rebase(r.after[5])[0].address.startsWith("land/"), "in the landing's Goal");
  assert.deepEqual(updates(r.after[5]).map((x) => x.state), ["done"], "a conflict is the agent's, not the user's");
  waitsOnPr(r.after[5], "the same landing");
  assert.match(r.sent.at(-1), /Your current Step, land\/[a-z0-9-]+:\n.*rebase/is, "handed to its agent as its Step");
  assert.ok(r.sent.some((m) => /^Updating .* conflicts with its base: the rebase is a task in your Runbook\./.test(m)), "with no agent running, the user's Update starts one with it");
  assert.ok(!r.sent.some((m) => /add the land Runbook again/.test(m)), "never a second landing");
  assert.equal(rebase(r.after[6])[0].state, "done");
  waitsOnPr(r.after[6], "go waits on for the PR to merge");
});

test("a conflict GitHub reports by itself is the same one Step, and a later conflict gives another", (t) => {
  const r = drive(t, [["land"], ["pr", DIRTY], ["look"], ["look"], ["bus", "step", { close: true }], ["pr", CLEAN], ["look"], ["pr", DIRTY], ["look"]]);
  const rebase = (tasks) => tasks.filter((x) => x.kind === "work" && /rebase/i.test(x.text)).map((x) => x.state);
  assert.deepEqual(rebase(r.after[3]), ["running"]);
  assert.deepEqual(rebase(r.after[8]), ["done", "running"]);
});

test("a landing no Runbook Step started gets the same task, the slot's only one; a slot closed while its PR is open gets none", (t) => {
  const r = drive(t, [["open"], ["pr", BEHIND, "ok"], ["look"], ["update"], ["look"]]);
  assert.equal(r.results[0].code, 0, JSON.stringify(r.results[0]));
  assert.deepEqual(r.after[2].map((x) => [x.for, x.state]), [["pr-update", "running"]]);
  assert.deepEqual(r.after[4].map((x) => [x.for, x.state]), [["pr-update", "done"]]);
  const closed = drive(t, [["open"], ["js", `(await import(mod + "/worker/records.js")).writeSlot("demo@t1", { closed: true });`], ["pr", BEHIND], ["look"]]);
  assert.deepEqual(closed.after[3], []);
});

test("an update task finished before a landing never counts as the user's approval of it on a gated issue", (t) => {
  const r = drive(t, [["open"], ["pr", BEHIND, "ok"], ["look"], ["update"], ["look"],
    ["js", `(await import(mod + "/worker/issues.js")).setLeash("demo#t1", "gated");`],
    ["bus", "step", { change: { add: { id: "sneak", kind: "action", text: "Land.", with: { action: "land", summary: "x" } } } }]]);
  assert.equal(updates(r.after[4])[0].state, "done");
  assert.notEqual(at(r.after[6], "sneak")?.state, "done", "land runs only after the user's own Approve");
  assert.ok(r.after[6].some((x) => /runs on a gated issue only after the user approves it/.test(x.text)));
});

// The land Runbook's go waiting on its PR, with the update task the hub put before it.
const LANDING = {
  template: null, held: false, next: 3,
  sections: { "": [
    { add: { id: "pr-update", kind: "wait", text: "The PR is behind main. GitHub needs it up to date before it can merge.", with: { for: "pr-update", url: URL_ }, beside: true }, after: null, by: null, at: "2026-12-23T00:00:00Z" },
    { add: { id: "go", kind: "action", text: "Land t1.", with: { action: "land" } }, after: "pr-update", by: null, at: "2026-12-23T00:00:00Z" },
  ] },
  states: { "pr-update": { state: "running", at: "2026-12-23T00:01:00Z", by: null }, go: { state: "running", at: "2026-12-23T00:00:30Z", by: null, waiting: { landing: true } } },
};
const RECORD = { landing: { method: "pr", state: "pr", url: URL_, at: "2026-12-23T00:00:30Z" } };
const behind = (yes) => ({ landings: { [SLOT]: { url: URL_, base: "main", repo: "demo", behind: yes } } });

test("the Slot view draws no PR callout: the task has Update PR, in its row and its popup, asking the hub to update it, and nothing to press once it's up to date", async () => {
  const v = await slotView({ runbook: LANDING }, { record: RECORD, state: behind(true) });
  const tree = v.view.render(v.theme);
  assert.equal(find(tree, "slot-pr-behind"), null, "no callout");
  const row = find(tree, "slot-step-pr-update");
  assert.match(textOf(row), /The PR is behind main\./);
  assert.match(textOf(row), /Update PR/);
  assert.doesNotMatch(textOf(row), /Done|Approve/, "only its own button closes it");
  assert.match(textOf(tree), /Behind main/, "its Landing row still says how it stands");
  find(row, "slot-step-pr-update-update").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.ok(v.calls.some((c) => c.join(" ").includes(`land update ${SLOT}`)), JSON.stringify(v.calls));
  const popup = v.popup({ dialog: "slot-task", slot: SLOT, address: "pr-update", after: null });
  assert.match(textOf(popup.render(v.theme)), /Update PR/, "and in its popup");
  const now = await slotView({ runbook: LANDING }, { record: RECORD, state: behind(false) });
  assert.doesNotMatch(textOf(now.view.render(now.theme)), /Update PR/, "over, in the seconds before the hub closes it");
});
