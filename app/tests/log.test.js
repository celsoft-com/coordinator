// The hub's State and its log of Events: the only way State changes, applied in order and once, on disk before
// it counts, and replayed to the same State.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, env, node, MOD, freePort } from "./helpers.js";

const { apply, empty } = await import(join(MOD, "shared/state.js"));
const { openLog } = await import(join(MOD, "worker/log.js"));

const sent = (seq, to, message, state = "kept") => ({ seq, type: "message.sent", message: { at: `2026-11-13T00:00:0${seq}Z`, from: { slot: "api@fix" }, to, message, state } });

test("an Event applies once and in order: one already in is skipped, one after a gap is refused, one of an unknown kind is refused", () => {
  const one = apply(empty(), sent(1, "user", "hi"));
  assert.equal(one.seq, 1);
  assert.equal(apply(one, sent(1, "user", "hi")), one, "already in: State unchanged");
  assert.throws(() => apply(one, sent(3, "user", "late")), (e) => e.gap === true);
  assert.throws(() => apply(one, { seq: 2, type: "nothing.known" }), (e) => e.unknown === true);
  const given = empty();
  apply(given, sent(1, "user", "hi"));
  assert.deepEqual(given, empty(), "applying never changes the State it's given");
});

test("the log: each Event on disk before it counts; a restart replays it to the same State; saved State drops older Events", async (t) => {
  const dir = join(scratch(t), "log");
  const log = openLog(dir);
  log.append({ type: "repos.set", repos: ["org/api", "org/web"] });
  log.append({ type: "group.saved", name: "fix", group: { repos: ["api", "web"], lead: null, created: "t", follower_requests: [] } });
  log.append({ type: "message.sent", message: { at: "a", from: { slot: "api@fix" }, to: "web@fix", message: "one", state: "queued" } });
  log.append({ type: "message.seen", slot: "api@fix", at: "b" });
  const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((e) => [e.seq, e.type]), [[1, "repos.set"], [2, "group.saved"], [3, "message.sent"], [4, "message.seen"]], "on disk, numbered");
  assert.deepEqual(openLog(dir).state(), log.state(), "replayed from disk: the same State");
  assert.deepEqual(log.after(0).map((e) => e.seq), [1, 2, 3, 4]);
  assert.deepEqual(log.after(4), []);
  const waited = log.wait(4, 2000);
  log.append({ type: "message.taken", slot: "web@fix" });
  assert.deepEqual((await waited).map((e) => e.seq), [5], "a waiting asker gets the next Event as it's appended");
  log.save();
  assert.equal(readFileSync(join(dir, "events.jsonl"), "utf8"), "", "saved: older Events dropped");
  assert.equal(log.after(1), null, "Events gone: the asker loads State again");
  assert.deepEqual(openLog(dir).state(), log.state(), "saved State loads as it was");
  assert.throws(() => log.append({ type: "nothing.known" }), /no Event nothing.known/);
  assert.deepEqual(openLog(dir).state(), log.state(), "a refused Event is never written");
});

test("an Event only newer code knows, appended by another process while one waits, rejects the wait instead of crashing the process", async (t) => {
  const dir = join(scratch(t), "log");
  const log = openLog(dir);
  log.append({ type: "repos.set", repos: ["org/api"] });
  const waited = log.wait(1, 5000);
  writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ seq: 2, at: "t", type: "groups.newer", schema: 99 })}\n`, { flag: "a" });
  await assert.rejects(waited, (e) => e.unknown === true && /no Event groups.newer/.test(e.message));
});

test("each area's files from before the log come in once: what waited still waits, and taken stays taken", async (t) => {
  const home = scratch(t);
  const dir = join(home, "state");
  mkdirSync(join(dir, "pending/api"), { recursive: true });
  mkdirSync(join(dir, "slots/api"), { recursive: true });
  writeFileSync(join(dir, "messages.jsonl"), `${JSON.stringify({ at: "1", from: { slot: "web@fix" }, to: "api@fix", message: "your turn", state: "queued" })}\n${JSON.stringify({ at: "2", from: { slot: "api@fix" }, to: "user", message: "done", state: "kept" })}\n`);
  writeFileSync(join(dir, "pending/api/fix.jsonl"), `${JSON.stringify({ at: "1" })}\n`);
  writeFileSync(join(dir, "seen.json"), JSON.stringify({ "api@fix": "0" }));
  writeFileSync(join(dir, "slots/api/fix.json"), JSON.stringify({ machine: "box", stage: { name: "building", text: "it", at: "3" }, properties: [], badges: [] }));
  mkdirSync(join(dir, "changes"), { recursive: true });
  writeFileSync(join(dir, "changes/api.jsonl"), `${JSON.stringify({ n: 1, summary: "first" })}\n`);
  mkdirSync(join(dir, "hub/issues/fix/docs/plan"), { recursive: true });
  writeFileSync(join(dir, "hub/settings.json"), JSON.stringify({ development: "~/Dev", machines: ["box"] }));
  writeFileSync(join(dir, "hub/repos.json"), JSON.stringify({ repos: ["org/api"] }));
  mkdirSync(join(dir, "hub/repos"), { recursive: true });
  writeFileSync(join(dir, "hub/repos/api.json"), JSON.stringify({ land: "push" }));
  mkdirSync(join(dir, "hub/profiles"), { recursive: true });
  writeFileSync(join(dir, "hub/profiles/all.json"), JSON.stringify({ on_for: ["*"] }));
  writeFileSync(join(dir, "hub/issues/fix/issue.json"), JSON.stringify({ title: "Fix", repos: ["api"], lead: "api" }));
  writeFileSync(join(dir, "hub/issues/fix/docs/plan/doc.json"), JSON.stringify({ title: "Plan", versions: [{ n: 1, at: "4" }] }));
  const r = node(home, `
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const dir = process.env.HOME + "/state/log";
    const log = hubLog(dir);
    const m = messages({ log, agents: () => [], hc: () => "" });
    const before = { waiting: m.waiting(), inbox: m.inbox(), slot: log.state().slots["api@fix"], changes: log.state().changes.api, doc: log.state().docs.api.fix.plan, hub: log.state().hub, repos: log.state().repos, repoSettings: log.state().repoSettings, profiles: log.state().profiles, group: log.state().groups.fix, issue: log.state().issues.api.fix };
    m.take({ slot: "api@fix" });
    const { openLog } = await import(mod + "/worker/log.js");
    const again = openLog(dir);
    console.log(JSON.stringify({ before, after: messages({ log: again, agents: () => [], hc: () => "" }).waiting(), imported: again.state().imported, imports: again.after(0).filter((e) => e.type === "area.imported").length }));`);
  assert.deepEqual(r.before.waiting, { "api@fix": 1 }, "what waited for a next agent still does");
  assert.equal(r.before.inbox["api@fix"].unread, 1);
  assert.equal(r.before.slot.machine, "box", "a slot's record came in");
  assert.deepEqual(r.before.changes, [{ n: 1, summary: "first" }], "a repo's Change Summaries came in");
  assert.equal(r.before.doc.title, "Plan", "a document's record came in");
  assert.deepEqual(r.before.hub, { development: "~/Dev", machines: ["box"] }, "the hub's settings came in");
  assert.deepEqual([r.before.repos, r.before.repoSettings, r.before.profiles], [["org/api"], { api: { land: "push" } }, { all: { on_for: ["*"] } }], "the repos, the user's settings for them, and the user's profiles came in");
  assert.deepEqual([r.before.group.repos, r.before.group.lead, r.before.issue.title], [["api"], "api@fix", "Fix"], "then its group made from its slots and issue, the issue's lead its, and the issue kept in its repo's list");
  assert.deepEqual(r.after, {}, "taken stays taken");
  const { IMPORTS } = await import(join(MOD, "worker/imports.js"));
  const { FEATURES } = await import(join(MOD, "shared/features.js"));
  assert.deepEqual(r.imported, [...Object.keys(IMPORTS), "groups", "default-group", "issues-per-repo", ...FEATURES.filter((f) => f.from).map((f) => `feature:${f.name}`), "tasks-retired", "runbooks-copied", "reapply-keeps", "script-asks"]);
  assert.equal(r.imports, Object.keys(IMPORTS).length, "each area once");
});

test("an area already in State isn't brought in again, even by two processes at once", () => {
  const twice = apply(apply(empty(), { seq: 1, type: "area.imported", area: "slots", data: { slots: { "a@b": { machine: "x" } } } }), { seq: 2, type: "area.imported", area: "slots", data: { slots: {} } });
  assert.deepEqual(twice.slots, { "a@b": { machine: "x" } });
  assert.deepEqual(apply({ ...empty(), imported: undefined, messages: [{ at: "1" }], seq: 5 }, { seq: 6, type: "area.imported", area: "messages", data: { messages: [] } }).messages, [{ at: "1" }], "State made before imports were recorded already had its messages");
});

test("the hub's API serves State and the Events after a number to the user's token only, waiting for the next one", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { openLog } = await import(mod + "/worker/log.js");
    const log = openLog(process.env.HOME + "/hublog");
    log.append({ type: "repos.set", repos: ["org/api", "org/web"] });
    log.append({ type: "group.saved", name: "fix", group: { repos: ["api", "web"], lead: null, created: "t", follower_requests: [] } });
    log.append({ type: "message.seen", slot: "api@fix", at: "a" });
    const s = await a.listen(() => {}, () => true, () => ({ hubState: () => ({ seq: log.state().seq, state: log.state() }), events: ({ after }) => log.wait(after, 3000) }));
    const get = (path, token = made.token) => fetch(made.url + path, { headers: { authorization: "Bearer " + token } }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const state = await get("/state");
    const waiting = get("/events?after=3");
    setTimeout(() => log.append({ type: "message.seen", slot: "web@fix", at: "b" }), 100);
    const next = await waiting;
    const old = await get("/events?after=0");
    const nobody = await get("/state", "nope");
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ state, next, old, nobody: nobody.status }));`, { COORD_API_PORT: port });
  assert.deepEqual([r.state.status, r.state.body.seq, r.state.body.state.seen], [200, 3, { "api@fix": "a" }]);
  assert.deepEqual(r.next.body.events.map((e) => [e.seq, e.slot]), [[4, "web@fix"]], "the request waited for the next Event");
  assert.deepEqual(r.old.body.events.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(r.nobody, 401);
});

test("several processes append at once: one log, every Event numbered once in one order, and a reader sees them all", async (t) => {
  const dir = join(scratch(t), "log");
  const reader = openLog(dir);
  reader.append({ type: "repos.set", repos: ["org/w0", "org/w1", "org/w2", "org/w3"] });
  reader.append({ type: "group.saved", name: "fix", group: { repos: ["w0", "w1", "w2", "w3"], lead: null, created: "t", follower_requests: [] } });
  const waited = reader.wait(2, 20000);
  const writer = (n) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", `const { openLog } = await import(${JSON.stringify(join(MOD, "worker/log.js"))});
        const log = openLog(${JSON.stringify(dir)});
        for (let i = 0; i < 25; i++) log.append({ type: "message.seen", slot: "w${n}@fix", at: String(i) });`]);
      t.after(() => child.kill("SIGKILL"));
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`writer ${n} exited ${code}`))));
    });
  await Promise.all([0, 1, 2, 3].map(writer));
  const seqs = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).seq);
  assert.deepEqual(seqs, Array.from({ length: 102 }, (_, i) => i + 1), "1 to 102 (the repos and their group, then theirs), each once, in order");
  assert.equal(reader.state().seq, 102, "a process opened before them sees every Event");
  assert.ok((await waited).length > 0, "and its waiters hear of them");
  assert.deepEqual(Object.keys(openLog(dir).state().seen).sort(), ["w0@fix", "w1@fix", "w2@fix", "w3@fix"]);
});

test("areas on the log write no files of their own: State changes only by Events", () => {
  for (const f of ["worker/records.js", "hub/messages.js", "shared/state.js", "worker/issues.js", "hub/changes.js", "worker/hub-settings.js", "worker/repo-list.js"]) {
    const src = readFileSync(join(MOD, f), "utf8");
    assert.ok(!/\b(writeFileSync|appendFileSync|writeFile|appendFile|rmSync|renameSync|mkdirSync)\b/.test(src), `${f} writes files`);
  }
});

test("an issue changed by several processes at once keeps every change: each reads and saves holding the log's lock", async (t) => {
  const home = scratch(t);
  makeHub(home);
  node(home, `(await import(mod + "/worker/repo-list.js")).add("org/demo"); console.log("{}");`);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.create({ slug: "busy", title: "Busy", repos: ["demo"] }); console.log("{}");`);
  const commenter = (n) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", `const i = await import(${JSON.stringify(join(MOD, "worker/issues.js"))});
        for (let k = 0; k < 10; k++) i.comment("busy", { text: "c${n}-" + k, by: "w${n}" });`], { env: env(home) });
      t.after(() => child.kill("SIGKILL"));
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`commenter ${n} exited ${code}`))));
    });
  await Promise.all([0, 1, 2].map(commenter));
  const comments = node(home, `const i = await import(mod + "/worker/issues.js"); console.log(JSON.stringify(i.show("busy").comments.map((c) => c.text)));`);
  assert.equal(comments.length, 30, "no comment lost");
  assert.equal(new Set(comments).size, 30);
});

test("no hub module names a file State was kept in before the log, except the one that brings them in", () => {
  const OLD = [/"messages\.jsonl"/, /"seen\.json"/, /"issue\.json"/, /"body\.md"/, /"doc\.json"/, /"repos\.json"/, /"skills\.json"/, /"skills-status\.json"/, /"throttle\.json"/, /"github-given\.json"/, /\(HUB, "settings\.json"\)/, /"slots"\)/, /"changes", `/, /\(STATE, "state\.json"\)/];
  for (const f of readdirSync(MOD).filter((f) => f.endsWith(".js") && f !== "imports.js")) {
    const src = readFileSync(join(MOD, f), "utf8");
    for (const re of OLD) assert.ok(!re.test(src), `${f} names ${re}`);
  }
});

test("replaying the log from nothing gives the State the hub holds, whatever kinds of Event made it", (t) => {
  const home = scratch(t);
  makeHub(home);
  const r = node(home, `
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const issues = await import(mod + "/worker/issues.js");
    const records = await import(mod + "/worker/records.js");
    const { setHubSettings } = await import(mod + "/worker/hub-settings.js");
    const repoList = await import(mod + "/worker/repo-list.js");
    const profiles = await import(mod + "/worker/profiles.js");
    const { changes } = await import(mod + "/hub/changes.js");
    const { logStore } = await import(mod + "/hub/land.js");
    const log = hubLog();
    repoList.add("org/api");
    setHubSettings({ machines: ["box"] });
    (await import(mod + "/worker/groups.js")).place("api", "fix");
    const m = messages({ log, agents: () => [], hc: () => "" });
    m.send({ from: { slot: "api@fix" }, to: "user", message: "hi" });
    m.markSeen({ slot: "api@fix" });
    issues.create({ slug: "fix", title: "Fix it", repos: ["api"] });
    issues.comment("fix", { text: "noted", by: "user" });
    records.writeSlot("api@fix", { machine: "box" });
    records.changeFeature("api@fix", "properties", { name: "PR", value: "7" });
    records.setBadge("api@fix", { name: "b", label: "Busy", tone: "info" });
    setHubSettings({ development: "~/Dev" });
    profiles.save("mine", { on_for: ["*"] });
    changes().add("api", { summary: "done" });
    logStore().put("landings", "api@fix", { url: "u" });
    log.append({ type: "throttle.saved", throttle: { machines: { box: { level: "ok" } } } });
    log.append({ type: "github.given", given: { box: { at: "now" } } });
    const fs = await import("node:fs");
    const { apply, empty } = await import(mod + "/shared/state.js");
    const dir = process.env.HOME + "/.local/state/coordinator/log";
    const saved = JSON.parse(fs.readFileSync(dir + "/state.json", "utf8"));
    const replayed = fs.readFileSync(dir + "/events.jsonl", "utf8").trim().split("\\n").map((l) => JSON.parse(l)).reduce(apply, saved);
    console.log(JSON.stringify({ same: JSON.stringify(replayed) === JSON.stringify(log.state()), kinds: [...new Set(log.after(0).map((e) => e.type))].length }));`);
  assert.equal(r.same, true);
  assert.ok(r.kinds >= 12, "made by every kind of change");
});

test("State, its reducer and what's worked out from it are pure, so the mod loads the same code as the hub", () => {
  for (const f of ["shared/state.js", "shared/derive.js"]) assert.ok(!/from "node:|from "fs|from "herdr"|import\(/.test(readFileSync(join(MOD, f), "utf8")), `${f} imports Node or Herdr`);
});
