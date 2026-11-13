// The hub's State and its log of Events: the only way State changes, applied in order and once, on disk before
// it counts, and replayed to the same State.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, env, node, MOD } from "./helpers.js";

const { apply, empty } = await import(join(MOD, "state.js"));
const { openLog } = await import(join(MOD, "log.js"));

const sent = (seq, to, message, state = "kept") => ({ seq, type: "message.sent", message: { at: `2026-11-13T00:00:0${seq}Z`, from: { slot: "api@fix" }, to, message, state } });

test("an Event applies once and in order: one already in is skipped, one after a gap is refused, one of an unknown kind is refused", () => {
  const one = apply(empty(), sent(1, "user", "hi"));
  assert.equal(one.seq, 1);
  assert.equal(apply(one, sent(1, "user", "hi")), one, "already in: State unchanged");
  assert.throws(() => apply(one, sent(3, "user", "late")), (e) => e.gap === true);
  assert.throws(() => apply(one, { seq: 2, type: "nothing.known" }), (e) => e.unknown === true);
  assert.deepEqual(empty(), { seq: 0, messages: [], pending: {}, seen: {} }, "applying never changes the State it's given");
});

test("the log: each Event on disk before it counts; a restart replays it to the same State; saved State drops older Events", async (t) => {
  const dir = join(scratch(t), "log");
  const log = openLog(dir);
  log.append({ type: "message.sent", message: { at: "a", from: { slot: "api@fix" }, to: "web@fix", message: "one", state: "queued" } });
  log.append({ type: "message.seen", slot: "api@fix", at: "b" });
  const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((e) => [e.seq, e.type]), [[1, "message.sent"], [2, "message.seen"]], "on disk, numbered");
  assert.deepEqual(openLog(dir).state(), log.state(), "replayed from disk: the same State");
  assert.deepEqual(log.after(0).map((e) => e.seq), [1, 2]);
  assert.deepEqual(log.after(2), []);
  const waited = log.wait(2, 2000);
  log.append({ type: "message.taken", slot: "web@fix" });
  assert.deepEqual((await waited).map((e) => e.seq), [3], "a waiting asker gets the next Event as it's appended");
  log.save();
  assert.equal(readFileSync(join(dir, "events.jsonl"), "utf8"), "", "saved: older Events dropped");
  assert.equal(log.after(1), null, "Events gone: the asker loads State again");
  assert.deepEqual(openLog(dir).state(), log.state(), "saved State loads as it was");
  assert.throws(() => log.append({ type: "nothing.known" }), /no Event nothing.known/);
  assert.deepEqual(openLog(dir).state(), log.state(), "a refused Event is never written");
});

test("the first time, State is seeded from the messages kept before the log, once", (t) => {
  const home = scratch(t);
  const dir = join(home, "state");
  mkdirSync(join(dir, "pending/api"), { recursive: true });
  writeFileSync(join(dir, "messages.jsonl"), `${JSON.stringify({ at: "1", from: { slot: "web@fix" }, to: "api@fix", message: "your turn", state: "queued" })}\n${JSON.stringify({ at: "2", from: { slot: "api@fix" }, to: "user", message: "done", state: "kept" })}\n`);
  writeFileSync(join(dir, "pending/api/fix.jsonl"), `${JSON.stringify({ at: "1" })}\n`);
  writeFileSync(join(dir, "seen.json"), JSON.stringify({ "api@fix": "0" }));
  const r = node(home, `
    const { openLog } = await import(mod + "/log.js");
    const { messages, seedMessages } = await import(mod + "/messages.js");
    const { empty } = await import(mod + "/state.js");
    const dir = process.env.HOME + "/state";
    const seed = () => ({ ...empty(), ...seedMessages(dir) });
    const log = openLog(dir + "/log", { seed });
    const m = messages({ log, agents: () => [], hc: () => "" });
    const before = { waiting: m.waiting(), inbox: m.inbox() };
    m.take({ slot: "api@fix" });
    const again = openLog(dir + "/log", { seed });
    console.log(JSON.stringify({ before, after: messages({ log: again, agents: () => [], hc: () => "" }).waiting() }));`);
  assert.deepEqual(r.before.waiting, { "api@fix": 1 }, "what waited for a next agent still does");
  assert.equal(r.before.inbox["api@fix"].unread, 1);
  assert.deepEqual(r.after, {}, "seeded once: taken stays taken");
});

test("the hub's API serves State and the Events after a number to the user's token only, waiting for the next one", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const r = node(home, `
    const a = await import(mod + "/api.js"); const made = a.newToken();
    const { openLog } = await import(mod + "/log.js");
    const log = openLog(process.env.HOME + "/hublog");
    log.append({ type: "message.seen", slot: "api@fix", at: "a" });
    const s = a.listen(() => {}, () => true, () => ({ hubState: () => ({ seq: log.state().seq, state: log.state() }), events: ({ after }) => log.wait(after, 3000) }));
    const get = (path, token = made.token) => fetch(made.url + path, { headers: { authorization: "Bearer " + token } }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const state = await get("/state");
    const waiting = get("/events?after=1");
    setTimeout(() => log.append({ type: "message.seen", slot: "web@fix", at: "b" }), 100);
    const next = await waiting;
    const old = await get("/events?after=0");
    const nobody = await get("/state", "nope");
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ state, next, old, nobody: nobody.status }));`, { COORD_API_HOST: "127.0.0.1", COORD_API_PORT: port });
  assert.deepEqual([r.state.status, r.state.body.seq, r.state.body.state.seen], [200, 1, { "api@fix": "a" }]);
  assert.deepEqual(r.next.body.events.map((e) => [e.seq, e.slot]), [[2, "web@fix"]], "the request waited for the next Event");
  assert.deepEqual(r.old.body.events.map((e) => e.seq), [1, 2]);
  assert.equal(r.nobody, 401);
});

test("several processes append at once: one log, every Event numbered once in one order, and a reader sees them all", async (t) => {
  const dir = join(scratch(t), "log");
  const reader = openLog(dir);
  const waited = reader.wait(0, 20000);
  const writer = (n) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", `const { openLog } = await import(${JSON.stringify(join(MOD, "log.js"))});
        const log = openLog(${JSON.stringify(dir)});
        for (let i = 0; i < 25; i++) log.append({ type: "message.seen", slot: "w${n}@fix", at: String(i) });`]);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`writer ${n} exited ${code}`))));
    });
  await Promise.all([0, 1, 2, 3].map(writer));
  const seqs = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).seq);
  assert.deepEqual(seqs, Array.from({ length: 100 }, (_, i) => i + 1), "1 to 100, each once, in order");
  assert.equal(reader.state().seq, 100, "a process opened before them sees every Event");
  assert.ok((await waited).length > 0, "and its waiters hear of them");
  assert.deepEqual(Object.keys(openLog(dir).state().seen).sort(), ["w0@fix", "w1@fix", "w2@fix", "w3@fix"]);
});
