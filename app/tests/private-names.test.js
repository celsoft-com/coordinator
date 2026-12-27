// Private names: a repo whose settings say private_names: true has everything Coordinator would push checked against its
// secret PRIVATE_NAMES (a regex a line, any case) before anything is pushed. A landing, push, work PR or moved slot that
// holds one is refused, saying where and never what. Every name here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, sh, env, node, slotRecord, coord, MOD } from "./helpers.js";

const NAMES = "zorblax|qq-\\d+";
const SHOWN = /zorblax|qq-\d/i;

// A repo demo landing by `land` with private_names on, its list `names` (null: none), and a slot demo@t1.
function repoWith(t, { names = NAMES, land = "push", on = true } = {}) {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo", land);
  if (on) settings(home, checkout, { land, private_names: true });
  if (names !== null) setNames(home, names);
  const w = startSlot(home, "demo", "t1");
  env(home);
  writeFileSync(join(home, ".test-bin/gh"), `#!/bin/sh\necho "$*" >> "${home}/gh.log"\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/5 ;; *) exit 1 ;; esac\n`);
  chmodSync(join(home, ".test-bin/gh"), 0o755);
  return { home, checkout, w };
}
const settings = (home, checkout, to) => {
  writeFileSync(join(checkout, ".coordinator/settings.json"), JSON.stringify(to));
  sh(home, "git add -A && git commit -q -m settings && git push -q origin main", checkout);
};
const setNames = (home, value) => node(home, `(await import(mod + "/worker/secrets-store.js")).change("demo", { PRIVATE_NAMES: ${JSON.stringify(value)} }); console.log("{}");`);

// A command run on the hub as the slot, as its bus does: { code, out, err }.
const as = (home, args, slot = "demo@t1") => node(home, `
  const { runHere } = await import(mod + "/worker/coord.js");
  const r = await runHere(${JSON.stringify(args)}, { as: ${JSON.stringify(slot)}, methods: { send: async () => ({}) } });
  console.log(JSON.stringify({ code: r.code, out: r.stdout, err: r.stderr }));`);
const LAND = ["land", "--summary", "Does it"];
const commit = (home, w, file, content, message = "work") => {
  writeFileSync(join(w, file), content);
  sh(home, `git add -A && git commit -q -m '${message}'`, w);
};
const refs = (home) => sh(home, `git --git-dir="${home}/remotes/demo.git" for-each-ref --format='%(refname) %(objectname)'`);

// `args` run as the slot is refused as `why` says, with nothing pushed, no PR opened, and no name in what's said, kept or logged.
function refused(home, args, why) {
  const before = refs(home);
  const r = as(home, args);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.err, why);
  assert.doesNotMatch(r.err + r.out, SHOWN);
  assert.equal(refs(home), before, "nothing pushed");
  assert.ok(!existsSync(join(home, "gh.log")), "gh never asked");
  assert.doesNotMatch(JSON.stringify(slotRecord(home, "demo@t1")), SHOWN);
  const log = join(home, ".local/state/coordinator/errors.log");
  assert.doesNotMatch(existsSync(log) ? readFileSync(log, "utf8") : "", SHOWN);
  return r.err;
}

test("a landing holding a private name in a file is refused with nothing pushed, naming the file and line, never the name; without it, it lands", (t) => {
  const { home, w } = repoWith(t);
  commit(home, w, "a.txt", "one\ntwo\nmade by ZorBlax\n");
  const said = refused(home, LAND, /a\.txt, line 3/);
  assert.match(said, /needs that commit rewritten, not a new one on top/);
  // Taken out by a commit on top, it's still in the branch's history.
  commit(home, w, "a.txt", "one\ntwo\n");
  refused(home, LAND, /a\.txt, line 3/);
  sh(home, "git reset -q --soft origin/main && git commit -q -m work", w);
  const r = as(home, LAND);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Landed demo@t1/);
});

test("a private name in a file's name, a commit's message or its author is refused, the name masked in the path shown", (t) => {
  const { home, w } = repoWith(t);
  const again = () => sh(home, "git reset -q --hard origin/main", w);
  sh(home, "mkdir -p docs/zorblax-notes", w);
  commit(home, w, "docs/zorblax-notes/a.txt", "fine\nqq-12\n");
  const said = refused(home, LAND, /the name of docs\/\[private\]\/a\.txt/);
  assert.match(said, /docs\/\[private\]\/a\.txt, line 2/);
  again();
  commit(home, w, "a.txt", "fine\n", "Fix it\n\nFor QQ-1234");
  refused(home, LAND, /the message of commit [0-9a-f]{7}, line 3/);
  again();
  writeFileSync(join(w, "a.txt"), "fine\n");
  sh(home, "git add -A && GIT_AUTHOR_EMAIL=me@zorblax.test git commit -q -m work", w);
  refused(home, LAND, /the author or committer of commit [0-9a-f]{7}/);
});

test("what a merge commit brings in itself is checked; a name already on the default branch, in a file the branch leaves alone, isn't", (t) => {
  const { home, checkout, w } = repoWith(t, { names: null, on: false });
  commit(home, checkout, "old.txt", "zorblax\n");
  sh(home, "git push -q origin main", checkout);
  settings(home, checkout, { land: "push", private_names: true });
  setNames(home, NAMES);
  sh(home, "git fetch -q && git reset -q --hard origin/main && git checkout -q -b side", w);
  commit(home, w, "side.txt", "side\n");
  sh(home, "git checkout -q t1", w);
  commit(home, w, "main.txt", "main\n");
  sh(home, "git merge -q --no-commit side && echo zorblax > slipped.txt && git add -A && git commit -q -m merged", w);
  refused(home, LAND, /slipped\.txt, line 1/);
  sh(home, "git reset -q --hard HEAD^1", w);
  assert.equal(as(home, LAND).code, 0);
});

test("a list that's missing, empty, no regex, or matches an empty string refuses, saying which and nothing of it", (t) => {
  const { home, w } = repoWith(t, { names: null });
  commit(home, w, "a.txt", "fine\n");
  refused(home, LAND, /PRIVATE_NAMES has no value/);
  setNames(home, "");
  refused(home, LAND, /PRIVATE_NAMES has no value/);
  setNames(home, "   ");
  refused(home, LAND, /PRIVATE_NAMES holds no names/);
  setNames(home, "zorblax(");
  refused(home, LAND, /PRIVATE_NAMES's line 1 isn't a regular expression/);
  setNames(home, "zorblax|");
  refused(home, LAND, /PRIVATE_NAMES's line 1 matches an empty string/);
  setNames(home, NAMES);
  assert.equal(as(home, LAND).code, 0);
});

test("push and a work PR refuse the same way, a PR's title, description and branch name included, and go through without a name", (t) => {
  const { home, w } = repoWith(t);
  const pr = (title, ...more) => ["pr", "--title", title, ...more];
  commit(home, w, "a.txt", "zorblax\n");
  refused(home, ["push"], /a\.txt, line 1/);
  refused(home, pr("Preview"), /a\.txt, line 1/);
  sh(home, "git reset -q --hard origin/main", w);
  commit(home, w, "a.txt", "fine\n");
  refused(home, pr("For Zorblax"), /the PR's title/);
  refused(home, pr("Preview", "--body", "fine\nqq-9"), /the PR's description, line 2/);
  sh(home, "git branch zorblax-work", w);
  refused(home, pr("Preview", "--head", "zorblax-work"), /the branch's name/);
  setNames(home, "");
  refused(home, ["push"], /PRIVATE_NAMES has no value/);
  refused(home, pr("Preview"), /PRIVATE_NAMES has no value/);
  setNames(home, NAMES);
  const pushed = as(home, ["push"]);
  assert.equal(pushed.code, 0, pushed.err);
  assert.match(refs(home), /refs\/heads\/t1 /);
  assert.equal(as(home, pr("Preview")).code, 0);
});

test("a checked push never overwrites what someone else pushed to the branch since", (t) => {
  const { home, w } = repoWith(t);
  commit(home, w, "a.txt", "fine\n");
  assert.equal(as(home, ["push"]).code, 0);
  sh(home, `git clone -q -b t1 "${home}/remotes/demo.git" "${home}/other" && cd "${home}/other" && git commit -q --allow-empty -m theirs && git push -q origin t1`);
  const theirs = refs(home);
  commit(home, w, "b.txt", "fine\n");
  const r = as(home, ["push"]);
  assert.match(r.err, /stale info/);
  assert.equal(refs(home), theirs);
});

test("a landing PR is refused for a name in its summary, before anything is pushed", (t) => {
  const { home, w } = repoWith(t, { land: "pr" });
  commit(home, w, "a.txt", "fine\n");
  refused(home, ["land", "--summary", "For Zorblax"], /the PR's description, line 1/);
  const r = as(home, LAND);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /pull\/5/);
});

test("the default branch or the pushed one turns the check on, so no branch turns off its own; a repo with neither lands as before", (t) => {
  const { home, checkout, w } = repoWith(t, { names: null });
  const says = (to) => commit(home, w, ".coordinator/settings.json", JSON.stringify(to));
  says({ land: "push", private_names: false });
  refused(home, LAND, /PRIVATE_NAMES has no value/);
  refused(home, ["push"], /PRIVATE_NAMES has no value/);
  settings(home, checkout, { land: "push" });
  sh(home, "git fetch -q && git reset -q --hard origin/main", w);
  commit(home, w, "a.txt", "zorblax\n");
  assert.equal(as(home, ["push"]).code, 0, "neither says so: pushed as before");
  says({ land: "push", private_names: true });
  refused(home, ["push"], /PRIVATE_NAMES has no value/);
  sh(home, "git reset -q --hard HEAD^1", w);
  assert.equal(as(home, LAND).code, 0);
});

test("a landing refused at its Turn for a private name gives the Turn to the next slot", async (t) => {
  const { home, w } = repoWith(t);
  commit(home, w, "a.txt", "zorblax\n");
  const b = startSlot(home, "demo", "t2");
  commit(home, b, "b.txt", "fine\n");
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { turn: { slot: "demo@t1", since: new Date().toISOString(), step: "landing", pid: null, land: {} }, waiting: [{ slot: "demo@t2", at: new Date().toISOString(), land: { summary: "b" } }] } }); console.log("{}");`);
  const r = as(home, LAND);
  assert.match(r.err, /a\.txt, line 1/);
  assert.equal(slotRecord(home, "demo@t1").landing.state, "refused");
  for (let i = 0; i < 300 && slotRecord(home, "demo@t2").landing?.state !== "landed"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(slotRecord(home, "demo@t2").landing.state, "landed");
});

test("the list reaches the slot's machine as a step's input alone, and is left in no file there", (t) => {
  const { home, w } = repoWith(t);
  commit(home, w, "a.txt", "zorblax\n");
  const r = coord(home, ["step", "push"], home, JSON.stringify({ name: "demo@t1", names: { on: true, list: "zorblax\nunused-plonk" } }));
  assert.match(r.err, /a\.txt, line 1/);
  assert.doesNotMatch(r.err + r.out, /zorblax|plonk/);
  const held = sh(home, `grep -rl plonk "${home}" || true`).trim();
  assert.equal(held, "", "no file holds it");
});

test("every push to a remote goes through the one checked push, and the hub asks for none without the names", () => {
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.m?js$/.test(e.name) ? [join(dir, e.name)] : []));
  const lines = files(join(MOD, "..", "..")).filter((f) => !/\/tests\/|node_modules/.test(f)).flatMap((f) => readFileSync(f, "utf8").split("\n").map((text) => ({ f: f.slice(join(MOD, "..", "..").length + 1), text })));
  // What launch.js names is what agents' settings refuse them.
  const pushes = lines.filter(({ text }) => !/Bash\(\$\{c\}\)/.test(text)).filter(({ text }) => /\b\w*(git|run|exec|spawn|own)\w*\([^\n]*["'`]push["'`]\s*[,\]]/i.test(text) || /["'`][^"'`]*\bgit (-\S+ \S+ )*push [^"'`]*["'`]/.test(text));
  assert.deepEqual(pushes.map((p) => p.f), ["mods/coordinator/worker/steps.js"], JSON.stringify(pushes));
  const asks = lines.filter(({ text }) => /(stepsFor|stepsOn)\(.*\)\.(push|workPr)\(/.test(text));
  assert.deepEqual(asks.map((p) => p.f), ["mods/coordinator/hub/land.js", "mods/coordinator/hub/land.js"], JSON.stringify(asks));
  assert.ok(asks.every(({ text }) => /names: privateNames\(/.test(text)));
});
