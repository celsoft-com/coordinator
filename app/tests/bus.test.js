// The bus: agents ask the hub through their Port's one MCP tool, send(type, body), known by their own token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { scratch, makeHub, env, node, MOD, freePort, placeOn } from "./helpers.js";

test("a request runs as the asking slot alone, typed: wrong types and bodies refused before anything runs", async (t) => {
  const home = scratch(t);
  const r = node(home, `
    const bus = await import(mod + "/hub/bus.js");
    const ran = [];
    const run = async (args, env) => { ran.push({ args, env }); return { code: 0, stdout: "ok", stderr: "" }; };
    const out = [
      await bus.handle("api@fix", "message", { to: "user", text: "Done with the API part." }, run),
      await bus.handle("api@fix", "issue", {}, run, "fix"),
      await bus.handle("api@fix", "nope", {}, run),
      await bus.handle("api@fix", "message", { to: "user" }, run),
      await bus.handle("api@fix", "stage", { name: "building", extra: 1 }, run),
    ];
    console.log(JSON.stringify({ out, ran, types: bus.catalog().map((c) => c.type) }));`);
  assert.deepEqual(r.ran[0], { args: ["send", "user", "Done with the API part."], env: { COORD_AS_SLOT: "api@fix" } });
  assert.deepEqual(r.ran[1].args, ["issue", "fix", "--json"], "the issue it works on by default");
  assert.equal(r.ran.length, 2);
  assert.match(r.out[2].stderr, /There's no type nope/);
  assert.match(r.out[3].stderr, /message needs text/);
  assert.match(r.out[4].stderr, /stage takes name, text; not extra/);
  assert.ok(["message", "read", "stage", "issue", "doc"].every((x) => r.types.includes(x)));
  assert.ok(!r.types.includes("plan"), "a document reaches the user for review only by a Runbook's Wait on it");
});

test("an agent opens an issue on the bus: on the hub, in its own repo unless it names others", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  for (const r of ["org/coordinator", "org/api", "org/web"]) execFileSync("node", [join(MOD, "hub/hub-run.js"), "repos", "add", r], { env: env(home) });
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "coordinator@herdr-mod": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const bus = (body) => fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify(body) }).then((r) => r.json());
    const mine = await bus({ type: "open", body: { slug: "hub-one-loop", title: "One hub in the mod", body: "panel-view still loops over hubs." } });
    const theirs = await bus({ type: "open", body: { slug: "fix-login", title: "Fix login", repos: "api, web", type: "bug", priority: 1 } });
    const listed = await bus({ type: "open", body: { slug: "listed", title: "Listed", repos: ["api", "web"] } });
    const seven = await bus({ type: "open", body: { slug: "too-urgent", title: "Seven", priority: 7 } });
    const again = await bus({ type: "open", body: { slug: "hub-one-loop", title: "Again" } });
    const bad = await bus({ type: "open", body: { slug: "Not A Branch", title: "x" } });
    s.forEach((x) => x.close()); console.log(JSON.stringify({ mine, theirs, listed, seven, again, bad }));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(r.mine.code, 0, r.mine.stderr);
  const mine = JSON.parse(r.mine.stdout);
  assert.deepEqual([mine.slug, mine.title, mine.repos, mine.type, mine.state, mine.body], ["hub-one-loop", "One hub in the mod", ["coordinator"], "task", "open", "panel-view still loops over hubs."]);
  assert.equal(mine.priority, 3, "opened without a priority, it's Medium");
  const theirs = JSON.parse(r.theirs.stdout);
  assert.deepEqual([theirs.id, theirs.type, theirs.priority], ["api#fix-login", "bug", 1], "one issue in each repo named");
  assert.equal(r.listed.code, 0, r.listed.stderr);
  assert.equal(JSON.parse(r.listed.stdout).id, "api#listed", "repos as a list, as text");
  assert.match(r.seven.stderr, /A priority is 1 Urgent, 2 High, 3 Medium, 4 Low\./);
  assert.match(r.again.stderr, /coordinator has an issue hub-one-loop already/);
  assert.notEqual(r.bad.code, 0);
  const listed = JSON.parse(execFileSync("node", [join(MOD, "hub/hub-run.js"), "issue", "ls", "--json"], { env: env(home), encoding: "utf8" }));
  assert.ok(["coordinator#hub-one-loop", "api#fix-login", "web#fix-login", "web#listed"].every((x) => JSON.stringify(listed).includes(x)), "on the hub's list, for the user to start");
});

test("issue with no slug from a slot with no issue is refused in one line, never coord's usage", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "repos", "add", "org/coordinator"], { env: env(home) });
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "coordinator@coordinator": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const mine = await fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify({ type: "issue", body: {} }) }).then((r) => r.json());
    s.forEach((x) => x.close()); console.log(JSON.stringify(mine));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(r.code, 2);
  assert.equal(r.stderr.trim(), "Name the issue: this slot works on no issue now.");
});

test("the hub's API answers an agent only by its own token, as its slot; the user's token isn't an agent's", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "api@fix": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const call = (token, body) => fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const tool = await call("agent-token", { type: "tool" });
    const catalog = await call("agent-token", { type: "catalog", body: {} });
    const one = await call("agent-token", { type: "catalog", body: { type: "push" } });
    const user = await call(made.token, { type: "catalog" });
    const nobody = await call("nope", { type: "catalog" });
    const bad = await call("agent-token", { type: "message", body: { to: "user" } });
    s.forEach((x) => x.close()); console.log(JSON.stringify({ tool, catalog, one, user: user.status, nobody: nobody.status, bad }));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  // The Port's own ask: its tool, every type on one short line, well within what Claude Code keeps of a tool.
  const tool = JSON.parse(r.tool.body.stdout);
  assert.equal(tool.name, "send");
  assert.ok(!/- land\(/.test(tool.description), "no agent lands by itself: only a Runbook's Action Step runs land");
  assert.ok(!tool.description.includes("ask_land"), "landing has no ask of its own: a Runbook's Steps approve and land");
  assert.match(tool.description, /- catalog\(type\?\): /);
  assert.ok(tool.description.length < 4096, `${tool.description.length} characters`);
  // catalog on the bus: every type's full description, or one's.
  assert.equal(r.catalog.body.code, 0);
  assert.match(r.catalog.body.stdout, /^- message: A message to another slot \(repo@group\), to whoever leads a group now \(lead:<group>,/m);
  assert.match(r.catalog.body.stdout, /^- changes: What landed in a repo before, newest first\. Body: /m);
  const { version } = JSON.parse(readFileSync(join(MOD, "shared", "version.json"), "utf8"));
  assert.equal(r.catalog.body.stdout.split("\n")[0], `Coordinator version ${version}`, "the version running now first");
  assert.match(r.one.body.stdout, /^Coordinator version \d+\n- push: /);
  assert.equal(r.one.body.stdout.trim().split("\n").length, 2);
  assert.deepEqual([r.user, r.nobody], [401, 401]);
  assert.match(r.bad.body.stderr, /message needs text/);
});

test("the Port speaks MCP: one tool, send, described with the hub's catalog; a call reaches the hub with the agent's token from its launch file", async (t) => {
  const home = scratch(t);
  const seen = [];
  const hub = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const call = JSON.parse(body);
      seen.push({ auth: req.headers.authorization, ...call });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(call.type === "tool" ? { code: 0, stdout: JSON.stringify({ name: "send", description: "One request, typed:\n- message(to, text): a message", inputSchema: { type: "object", properties: { type: { type: "string", enum: ["message"] }, body: { type: "object" } }, required: ["type"] } }), stderr: "" } : { code: 0, stdout: "kept for the user", stderr: "" }));
    });
  }).listen(0, "127.0.0.1");
  t.after(() => hub.close());
  await new Promise((r) => hub.once("listening", r));
  const file = join(home, "launch.json");
  mkdirSync(home, { recursive: true });
  writeFileSync(file, JSON.stringify({ hub: { url: `http://127.0.0.1:${hub.address().port}` }, token: "agent-token" }), { mode: 0o600 });
  const child = spawn("node", [join(MOD, "worker/port.js"), file], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const lines = [];
  let buf = "";
  child.stdout.on("data", (c) => {
    buf += c;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) lines.push(JSON.parse(buf.slice(0, i)));
  });
  const ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    for (let n = 0; n < 200 && !lines.some((l) => l.id === id); n++) await new Promise((r) => setTimeout(r, 10));
    return lines.find((l) => l.id === id);
  };
  assert.equal((await ask(1, "initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "bus");
  const tools = (await ask(2, "tools/list")).result.tools;
  assert.deepEqual(tools.map((x) => x.name), ["send"], "one tool, ever");
  assert.match(tools[0].description, /- message\(to, text\): a message/, "described as the hub describes it");
  const r = (await ask(3, "tools/call", { name: "send", arguments: { type: "message", body: { to: "user", text: "hi" } } })).result;
  assert.deepEqual([r.content[0].text, r.isError], ["kept for the user", false]);
  assert.deepEqual(seen.at(-1), { auth: "Bearer agent-token", type: "message", body: { to: "user", text: "hi" } });
  assert.ok(!child.spawnargs.join(" ").includes("agent-token"), "the token never on its command line");
});

test("the hub's server answers quick requests itself, as the asking slot, reaching its own methods directly; slow ones run in a process of their own", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "api@fix": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const seen = [];
    const methods = { send: (p) => { seen.push(p); return { state: "queued", at: "now" }; }, log: () => [] };
    const s = await a.listen(() => {}, () => true, () => methods);
    const bus = (body) => fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify(body) }).then((r) => r.json());
    const user = (args, input) => fetch(made.url + "/coord", { method: "POST", headers: { authorization: "Bearer " + made.token }, body: JSON.stringify({ args, input }) }).then((r) => r.json());
    const msg = await bus({ type: "message", body: { to: "user", text: "Done." } });
    const two = await Promise.all([bus({ type: "message", body: { to: "web@fix", text: "one" } }), user(["send", "api@fix", "two"])]);
    const slow = await user(["github", "accounts", "--json"]);
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ msg, two, seen, slow, quick: [a.quick(["send"]), a.quick(["issue", "draft"]), a.quick(["land"]), a.quick(["slot", "resume"])] }));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(r.msg.code, 0, r.msg.stderr);
  assert.match(r.msg.stdout, /has no agent running|Sent to the user/);
  // The two at once come on connections of their own, so either may arrive first.
  const [first, ...atOnce] = r.seen.map((p) => [p.from.slot, p.to, p.message]);
  assert.deepEqual(first, ["api@fix", "user", "Done."]);
  assert.deepEqual(atOnce.sort((a, b) => a[2].localeCompare(b[2])), [["api@fix", "web@fix", "one"], [null, "api@fix", "two"]], "each request as its own slot, even at once");
  assert.equal(r.slow.code, 0, "a slow command in a process of its own");
  assert.deepEqual(r.quick, [true, false, false, false]);
});

test("a message to lead:<group> on the bus is answered naming the slot it went to", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "api@fix": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); a.newToken();
    const seen = [];
    const methods = { send: (p) => { seen.push(p.to); return { state: "delivered", to: "web@fix", address: "t7", at: "now" }; } };
    const s = await a.listen(() => {}, () => true, () => methods);
    const out = await fetch(a.newToken().url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify({ type: "message", body: { to: "lead:Web Team", text: "ready" } }) }).then((r) => r.json());
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ out, seen }));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.deepEqual(r.seen, ["lead:Web Team"], "the hub's send resolves the address");
  assert.equal(r.out.stdout.trim(), "Sent to web@fix (t7).");
});

test("the hub knows a terminal's slot by the label its agent's start gave it alone, never by the worktree it started in", async () => {
  const { inSlots } = await import(join(MOD, "hub/server.js"));
  // As hc with no command lists them: cwd is where a terminal started, status an object.
  const terminals = [
    { address: "t51", cwd: "/Users/u", labels: { "coord.slot": "coordinator@herdr-mod" }, status: { app: "claude-code", state: "working" }, status_ms: 5, turn: 19 },
    { address: "box/t37", cwd: "/Users/u/.herdr/worktrees/dotfiles/setup", labels: { "coord.slot": "dotfiles@setup" }, status: { app: "claude-code", state: "done" }, turn: 6 },
    { address: "box/t38", cwd: "/Users/u/.herdr/worktrees/dotfiles/setup", labels: {}, status: { state: "working" }, turn: 1 },
    { address: "t4y", cwd: "/Users/u", labels: {}, status: { app: "claude-code", state: "idle" } },
    { address: "t4t", cwd: "/Users/u/.herdr/worktrees/api/fix", labels: {}, status: null },
  ];
  assert.deepEqual(inSlots(terminals), [
    { repo: "coordinator", group: "herdr-mod", slot: "coordinator@herdr-mod", address: "t51", status: "working", idleSince: 5, turn: 19 },
    { repo: "dotfiles", group: "setup", slot: "dotfiles@setup", address: "box/t37", status: "done", idleSince: null, turn: 6 },
  ], "a program with no label is no slot's agent, in its worktree or not; a terminal with no agent is none");
});

test("a resting agent's own programs still running, which Claude Code reports as records of its terminal, are kept on its slot's agent; none while it works", async () => {
  const { slotAgents } = await import(join(MOD, "hub/server.js"));
  const running = { bsyehijjr: { app: "claude-code", state: "working", title: "mise run app-test" } };
  const agents = (status, records) => slotAgents([{ address: "t51", labels: { "coord.slot": "coordinator@herdr-mod" }, status: { app: "claude-code", state: status }, records, turn: 1 }], () => true, "mini")["coordinator@herdr-mod"];
  assert.deepEqual(agents("done", running), { machine: "mini", address: "t51", status: "done", turn: 1, running: true });
  assert.deepEqual(agents("done", { bsyehijjr: { app: "claude-code", state: "done" } }), { machine: "mini", address: "t51", status: "done", turn: 1 });
  assert.deepEqual(agents("idle", undefined), { machine: "mini", address: "t51", status: "idle", turn: 1 });
  assert.deepEqual(agents("working", running), { machine: "mini", address: "t51", status: "working", turn: 1 });
});

test("a request on the bus reaches its slot's agent's terminal: its stage and messages label it", async () => {
  const { addressed } = await import(join(MOD, "hub/server.js"));
  const agents = () => [{ slot: "api@fix", address: "box/t4" }];
  assert.deepEqual(addressed({ slot: "api@fix", address: null }, agents), { slot: "api@fix", address: "box/t4" });
  assert.deepEqual(addressed({ slot: "web@fix", address: null }, agents), { slot: "web@fix", address: null }, "no agent: no terminal");
  assert.deepEqual(addressed({ name: "the user" }, agents), { name: "the user" });
});

test("coord does only system work: a hub command run as coord is refused, pointing an agent to its bus tool; the hub runs them itself", (t) => {
  const home = scratch(t);
  makeHub(home);
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "repos", "add", "org/demo"], { env: env(home) });
  let refused;
  try {
    execFileSync("node", [join(MOD, "worker/coord.js"), "issue", "new", "t1", "A thing"], { env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    refused = e;
  }
  assert.equal(refused?.status, 2, "refused");
  assert.match(refused.stderr, /coord issue new isn't a coord command: coord does only a machine's system work\. Agents: use your bus tool, send\(type, body\)/);
  assert.equal(execFileSync("node", [join(MOD, "worker/coord.js"), "remind"], { env: env(home), encoding: "utf8" }), "", "system work runs");
  assert.match(execFileSync("node", [join(MOD, "hub/hub-run.js"), "issue", "new", "t1", "A thing", "--repos", "demo"], { env: env(home), encoding: "utf8" }), /demo#t1: A thing/, "the hub's own process runs any command");
});

// Every command coord.js dispatches, as "command" or "command sub", its subs read from its area's source: those its
// function tests, or a function below it no other command names.
async function hubCommands() {
  const { COMMANDS } = await import(join(MOD, "worker/coord.js"));
  const out = new Set(Object.keys(COMMANDS));
  for (const dir of ["worker", "hub"])
    for (const f of readdirSync(join(MOD, dir)).filter((f) => /^commands-.*\.js$/.test(f))) {
      const { default: area } = await import(join(MOD, dir, f));
      const commands = new Map(Object.entries(area).map(([name, fn]) => [fn.name, name.split(" ")[0]]));
      let current = null;
      for (const line of readFileSync(join(MOD, dir, f), "utf8").split("\n")) {
        const fn = /^async function (\w+)\(/.exec(line);
        if (fn) current = commands.get(fn[1]) ?? current;
        for (const m of line.matchAll(/(?:sub|args\[0\]|f\.rest\[0\]) === "([\w-]+)"/g)) if (current) out.add(`${current} ${m[1]}`);
      }
    }
  return out;
}

test("every command coord.js dispatches is one of its area's, and every area's command is dispatched", async () => {
  const { COMMANDS } = await import(join(MOD, "worker/coord.js"));
  const areas = new Set();
  for (const [name, load] of Object.entries(COMMANDS)) {
    const { default: area } = await load();
    assert.equal(typeof area[name], "function", name);
    areas.add(area);
  }
  assert.deepEqual([...areas].flatMap((a) => Object.keys(a)).sort(), Object.keys(COMMANDS).sort());
});

test("agents do everything through the bus: every hub command has a bus type, except system work and those named as the user's or the server's own", async () => {
  const { TYPES, OFF_BUS } = await import(join(MOD, "hub/bus.js"));
  const { system } = await import(join(MOD, "worker/coord.js"));
  const all = await hubCommands();
  const subs = new Set([...all].filter((c) => c.includes(" ")).map((c) => c.split(" ").join("\u0000")));
  const name = (args) => (subs.has(`${args[0]}\u0000${args[1]}`) ? `${args[0]} ${args[1]}` : args[0]);
  const sample = (s) => (s.type === "boolean" ? true : s.type === "integer" ? 1 : "x");
  const covered = new Set();
  for (const t of Object.values(TYPES)) {
    if (!t.args) continue;
    const required = Object.fromEntries((t.required ?? []).map((k) => [k, sample(t.body[k])]));
    for (const body of [required, ...Object.entries(t.body).map(([k, s]) => ({ ...required, [k]: sample(s) }))]) covered.add(name(t.args(body, "demo@t1", "t1", "/tmp/f")));
  }
  covered.add("doc publish");
  // These take a subcommand always: there's no plain doc, say.
  for (const c of ["doc", "hub", "landings", "view"]) all.delete(c);
  const missing = [...all].filter((c) => !system(c.split(" ")) && !Object.hasOwn(OFF_BUS, c) && !covered.has(c));
  assert.deepEqual(missing, [], "hub commands an agent can't reach through the bus");
});

test("an agent changes an issue on the bus as the user would: edits it, links it, sets its leash, lists its documents, then closes it", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "coordinator@fix-login": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "repos", "add", "org/coordinator"], { env: env(home) });
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "issue", "new", "fix-login", "Fix login", "--repos", "coordinator"], { env: env(home) });
  // Its slot in a group, working on it.
  placeOn(home, "coordinator", "fix-login");
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("coordinator@fix-login", "fix-login"); console.log("{}");`);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); a.newToken(); const s = await a.listen();
    const url = "https://localhost:" + process.env.COORD_API_PORT;
    const bus = (type, body) => fetch(url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify({ type, body }) }).then((r) => r.json());
    const out = {};
    out.edit = await bus("edit", { title: "Fix the login page", type: "bug", priority: 2 });
    out.link = await bus("link", { label: "Ticket", url: "https://example.com/T-1" });
    out.leash = await bus("leash", { leash: "free" });
    out.docs = await bus("docs", {});
    out.close = await bus("close", { note: "done elsewhere" });
    s.forEach((x) => x.close()); console.log(JSON.stringify(out));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  for (const [k, v] of Object.entries(r)) assert.equal(v.code, 0, `${k}: ${v.stderr}`);
  const issue = JSON.parse(r.close.stdout);
  assert.deepEqual([issue.title, issue.type, issue.priority, issue.leash, issue.state, issue.closed.note], ["Fix the login page", "bug", 2, "free", "closed", "done elsewhere"]);
  assert.deepEqual(issue.links.map((l) => [l.label, l.url, l.by]), [["Ticket", "https://example.com/T-1", "coordinator@fix-login"]], "linked as the agent's slot");
  assert.deepEqual(JSON.parse(r.docs.stdout), []);
});

test("the user's console: MCP over HTTP at /mcp with the user's token alone, its one tool acting as the user, approvals and answers included", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "demo@t1": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "repos", "add", "org/demo"], { env: env(home) });
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "issue", "new", "t1", "One", "--repos", "demo"], { env: env(home) });
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "plan", "https://example.com/plan", "--name", "Plan", "--issue", "t1"], { env: env(home) });
  execFileSync("node", ["--input-type=module", "-e", `const { setHubSettings } = await import(${JSON.stringify(MOD)} + "/worker/hub-settings.js"); setHubSettings({ machines: ["box", "far"], last_machine: "far" });`], { env: env(home) });
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const mcp = (token, msg) => fetch(made.url + "/mcp", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(msg) }).then(async (r) => ({ status: r.status, body: r.status === 202 ? null : await r.json() }));
    const call = (type, body) => mcp(made.token, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "send", arguments: { type, body } } });
    const out = {};
    out.init = await mcp(made.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    out.note = await mcp(made.token, { jsonrpc: "2.0", method: "notifications/initialized" });
    out.list = await mcp(made.token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    out.approve = await call("approve", { slug: "t1", plan: "Plan" });
    out.noSlug = await call("issue", {});
    out.stage = await call("stage", { name: "building" });
    out.start = await call("start", { slug: "t1" });
    out.agent = await mcp("agent-token", { jsonrpc: "2.0", id: 3, method: "tools/list" });
    out.get = (await fetch(made.url + "/mcp", { headers: { authorization: "Bearer " + made.token } })).status;
    s.forEach((x) => x.close()); console.log(JSON.stringify(out));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(r.init.body.result.serverInfo.name, "bus");
  assert.equal(r.note.status, 202, "a notification gets no answer");
  const tool = r.list.body.result.tools[0];
  assert.equal(tool.name, "send");
  const listed = [...tool.description.matchAll(/^- ([a-z]+)\(/gm)].map((m) => m[1]);
  assert.ok(["approve", "follower", "read", "issues", "catalog"].every((x) => listed.includes(x)) && !listed.includes("land"), "the user's types, not a slot's own work");
  assert.equal(tool.inputSchema.properties.type.enum, undefined, "any type: one the hub gained since it started can be sent");
  // Its description lists every type on one line, within what Claude Code keeps of a tool loaded up front (4,096
  // characters), so none is cut off.
  assert.ok(tool.description.length <= 4096, `${tool.description.length} characters`);
  const { USER_TYPES } = await import(join(MOD, "hub/bus.js"));
  for (const x of Object.keys(USER_TYPES)) assert.match(tool.description, new RegExp(`^- ${x}\\(`, "m"), x);
  // A group holds slots, never repos or a branch: nothing puts a repo in one or gives it a branch.
  assert.ok(!("group_add" in USER_TYPES) && !("group_drop" in USER_TYPES), "no group_add or group_drop");
  assert.deepEqual(Object.keys(USER_TYPES.group_new.body), ["group"]);
  assert.match(tool.description, /^- group_new\(group\): make and name a group$/m);
  assert.match(tool.description, /^- start\(slug, slot\?, group\?, branch\?, machine\?, task\?, keep\?\): start an issue in a slot of its repo/m);
  assert.ok(!r.approve.body.result.isError, r.approve.body.result.content[0].text);
  assert.match(r.approve.body.result.content[0].text, /"approved"/);
  assert.match(r.noSlug.body.result.content[0].text, /issue needs slug/);
  assert.match(r.stage.body.result.content[0].text, /There's no type stage/);
  assert.match(r.start.body.result.content[0].text, /Say which machine to start it on: box or far\./, "two machines run agents: no machine is picked for the user, not even the last pick");
  assert.equal(r.agent.status, 401, "an agent's token isn't the user's");
  assert.equal(r.get, 405);
});

test("the console's newer types run through /mcp, and its repos are text or a list", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  for (const r of ["org/demo", "org/api"]) execFileSync("node", [join(MOD, "hub/hub-run.js"), "repos", "add", r], { env: env(home) });
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const mcp = (msg) => fetch(made.url + "/mcp", { method: "POST", headers: { authorization: "Bearer " + made.token, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(msg) }).then((r) => r.json());
    const call = async (type, body) => { const x = (await mcp({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "send", arguments: { type, body } } })).result; return { isError: x.isError, text: x.content[0].text }; };
    const out = {};
    out.list = (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).result.tools[0];
    out.catalog = await call("catalog", { type: "close_slot" });
    out.closeSlot = await call("close_slot", { slot: "demo@nowhere" });
    out.moveSlot = await call("move_slot", { slot: "demo@nowhere", to: "box" });
    out.text = await call("open", { slug: "as-text", title: "As text", repos: "demo" });
    out.list1 = await call("open", { slug: "as-list", title: "As a list", repos: ["demo"] });
    out.edit = await call("edit", { slug: "as-list", repos: ["demo"] });
    out.other = await call("edit", { slug: "as-list", repos: ["demo", "api"] });
    out.bad = await call("open", { slug: "bad-list", title: "Bad", repos: [1] });
    s.forEach((x) => x.close()); console.log(JSON.stringify(out));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(r.list.inputSchema.properties.type.enum, undefined);
  for (const x of ["catalog", "close_slot", "move_slot", "update_pr", "pair"]) assert.match(r.list.description, new RegExp(`^- ${x}\\(`, "m"), x);
  assert.equal(r.catalog.isError, false, r.catalog.text);
  assert.match(r.catalog.text, /^Coordinator version \d+\n- close_slot: Closes a slot/, "catalog gives the console's own type in full");
  for (const k of ["closeSlot", "moveSlot"]) assert.doesNotMatch(r[k].text, /There's no type|needs |takes /, `${k} reaches its command: ${r[k].text}`);
  assert.equal(r.text.isError, false, r.text.text);
  assert.deepEqual(JSON.parse(r.text.text).repos, ["demo"]);
  assert.equal(r.list1.isError, false, r.list1.text);
  assert.deepEqual(JSON.parse(r.list1.text).repos, ["demo"], "a list opens the same issue as text");
  assert.equal(r.edit.isError, false, r.edit.text);
  assert.deepEqual(JSON.parse(r.edit.text).repos, ["demo"]);
  assert.match(r.other.text, /demo#as-list is demo's issue: open another in each other repo it needs\./, "an issue stays in its repo");
  assert.equal(r.bad.isError, true);
  assert.match(r.bad.text, /repos is text or a list of text/);
});

test("the console gets a code that pairs the user's browser, and the page to type it on; an agent has no such type", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const bus = await import(mod + "/hub/bus.js");
    const mcp = (msg) => fetch(made.url + "/mcp", { method: "POST", headers: { authorization: "Bearer " + made.token, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(msg) }).then((r) => r.json());
    const answer = (await mcp({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "send", arguments: { type: "pair", body: {} } } })).result;
    const got = JSON.parse(answer.content[0].text);
    const paired = await fetch(made.url + "/pair", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code: got.code, back: "/docs/" }).toString() });
    const agent = await bus.handle("demo@t1", "pair", {}, async () => ({ code: 0, stdout: "ran", stderr: "" }));
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ isError: answer.isError, got, made: made.url, paired: [paired.status, paired.headers.get("set-cookie")], agent }));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  assert.equal(r.isError, false);
  assert.match(r.got.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(r.got.minutes, 10);
  assert.equal(r.got.url, `${r.made}/docs/`, "the hub's page to type it on, at its name");
  assert.equal(r.paired[0], 303, "the code pairs a browser");
  assert.match(r.paired[1], /^coord_browser=[0-9a-f]{64};/);
  assert.equal(r.agent.code, 2);
  assert.match(r.agent.stderr, /There's no type pair/, "an agent never gets a code");
});

test("the console and Create issue draft an issue the same way: one description gives the same prompt, type and priority", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  const answer = JSON.stringify({ structured_output: { slug: "login-broken", title: "Fix the login page", body: "Login fails.\nTests: login works.", type: "bug", priority: 1 } });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nn=$(cat "${home}/calls" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${home}/calls"\nfor a; do last="$a"; done; printf %s "$last" > "${home}/prompt-$n"\nprintf '%s\\n' '${answer}'\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const withClaude = { ...env(home), PATH: `${bin}:${env(home).PATH}` };
  const about = "Nobody can log in since this morning";
  const port = freePort();
  const consoleDraft = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const r = await fetch(made.url + "/mcp", { method: "POST", headers: { authorization: "Bearer " + made.token, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send", arguments: { type: "draft", body: { about: ${JSON.stringify(about)} } } } }) }).then((r) => r.json());
    s.forEach((x) => x.close()); console.log(r.result.content[0].text.split("\\n").join(" "));`], { env: { ...withClaude, COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  const dialogDraft = JSON.parse(execFileSync("node", [join(MOD, "hub/hub-run.js"), "issue", "draft", about, "--json"], { env: withClaude, encoding: "utf8" }));
  assert.equal(readFileSync(join(home, "prompt-1"), "utf8"), readFileSync(join(home, "prompt-2"), "utf8"), "Claude is asked the same way");
  assert.deepEqual([consoleDraft.type, consoleDraft.priority], ["bug", 1]);
  assert.deepEqual([dialogDraft.type, dialogDraft.priority], [consoleDraft.type, consoleDraft.priority]);
  assert.equal(dialogDraft.body, consoleDraft.body);
});

test("comment on the bus edits or removes a comment by when it was made, as the slot", (t) => {
  const home = scratch(t);
  const r = node(home, `
    const bus = await import(mod + "/hub/bus.js");
    const ran = [];
    const run = async (args, env) => { ran.push({ args, env }); return { code: 0, stdout: "ok", stderr: "" }; };
    await bus.handle("api@fix", "comment", { text: "new" }, run, "fix");
    await bus.handle("api@fix", "comment", { at: "2026-11-15T00:00:00.000Z", text: "better" }, run, "fix");
    await bus.handle("api@fix", "comment", { slug: "other", at: "2026-11-15T00:00:00.000Z", remove: true }, run);
    console.log(JSON.stringify(ran));`);
  assert.deepEqual(r.map((x) => x.args), [
    ["issue", "comment", "fix", "new"],
    ["issue", "comment", "fix", "--at", "2026-11-15T00:00:00.000Z", "better"],
    ["issue", "comment", "other", "--at", "2026-11-15T00:00:00.000Z", "--remove"],
  ]);
  assert.ok(r.every((x) => x.env.COORD_AS_SLOT === "api@fix"));
});
