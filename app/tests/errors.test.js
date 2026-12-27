// Coordinator's error logs: each machine's errors.log, written by coord there (and on the hub by its server and for
// the user's mod), read by the hub's `errors` with every machine's, and on the bus for agents.
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fake, realExec } from "herdr";
import { fakeCx } from "gpui-kit";
import { scratch, makeHub, hubHome, node, coord, json, setHub, putMachine, standIns, fakeHubApi, API, MOD, appMods, env } from "./helpers.js";

const LOG = ".local/state/coordinator/errors.log";
const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

test("an error's key is the same for every repeat of it, its numbers and paths aside; only our own code's errors are bugs", async () => {
  const { errorKey, errorLine, isBug } = await import(join(MOD, "shared/errors.js"));
  const a = errorKey({ place: "hub", source: "coord issue", message: "Cannot read properties of undefined (reading 'x') at /a/b/c.js:12" });
  const b = errorKey({ place: "hub", source: "coord issue", message: "Cannot read properties of undefined (reading 'x') at /d/e.js:99" });
  assert.equal(a, b);
  assert.notEqual(a, errorKey({ place: "mod", source: "coord issue", message: "Cannot read properties of undefined (reading 'x') at /a/b/c.js:12" }));
  const line = errorLine({ place: "mod", source: "panel: draw", error: new TypeError("boom") });
  assert.deepEqual(Object.keys(line), ["at", "place", "machine", "version", "source", "message", "stack", "key"]);
  assert.match(line.stack, /^TypeError: boom/);
  assert.ok(isBug(new TypeError("x")) && isBug(new ReferenceError("x")));
  assert.ok(!isBug(new Error("No issue x.")), "a refusal isn't a bug");
  assert.ok(!isBug(new TypeError("fetch failed")), "nor is the network");
});

test("a bug in a hub command is logged with the command it broke; a refusal isn't; the log rolls over at its limit, keeping one old file", (t) => {
  const home = scratch(t);
  makeHub(home);
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const { Refusal } = await import(mod + "/worker/refusal.js");
    const bug = await runHere(["ls"], { methods: { ls: () => null.x } });
    const refused = await runHere(["ls"], { methods: { ls: () => { throw new Refusal("No agents here.", 3); } } });
    console.log(JSON.stringify({ bug, refused }));`);
  assert.equal(r.bug.code, 1);
  assert.equal(r.refused.code, 3);
  const [line, ...more] = lines(join(home, LOG));
  assert.deepEqual(more, [], "the refusal isn't logged");
  assert.equal(line.place, "hub");
  assert.equal(line.source, "coord ls");
  assert.match(line.message, /Cannot read properties of null/);
  assert.match(line.stack, /TypeError/);
  assert.match(line.version, /^\d+-/);
  // Past its limit, the log is errors.log.1 and a new one starts; both are read.
  writeFileSync(join(home, LOG), `${JSON.stringify({ ...line, at: "2000-01-01T00:00:00.000Z" })}\n`.padEnd(1024 * 1024 + 10, " "));
  node(home, `const { logError } = await import(mod + "/worker/errors.js"); logError(new RangeError("too far"), "test"); console.log("{}");`);
  assert.ok(statSync(join(home, `${LOG}.1`)).size > 1024 * 1024);
  assert.deepEqual(lines(join(home, LOG)).map((l) => l.message), ["too far"]);
  const read = node(home, `const { readErrors } = await import(mod + "/worker/errors.js"); console.log(JSON.stringify(readErrors({ since: "2001-01-01" })));`);
  assert.deepEqual(read.map((l) => l.message), ["too far"], "since: only those after");
});

test("a hub command whose reader is gone before it prints (the hub's server moved to a new version meanwhile) finishes its work and logs nothing", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const child = spawn("node", [join(MOD, "hub/hub-run.js"), "hub", "settings"], { cwd: home, env: env(home), stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  child.stdout.destroy();
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0, err);
  assert.deepEqual(lines(join(home, LOG)), []);
});

test("errors on the hub: the mod's reported errors and the hub's own, with each machine's that runs agents, oldest first, each naming its machine", (t) => {
  const home = hubHome(t);
  setHub(home, { self: "hub", machines: ["hub", "box", "far", "bare"] });
  putMachine(home, "box");
  putMachine(home, "far");
  putMachine(home, "bare");
  writeFileSync(join(home, ".unreachable-far"), "");
  // bare's last check found no Node there, so coord can't run to read its log: named once as not set up, never read.
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "checks.read", machine: "bare", check: { problems: [{ id: "node", level: "error", say: "Node isn't installed.", fix: "Install it.", cmd: null }], github: null, at: 1 } }); console.log("{}");`);
  // box's own log, as coord there writes it.
  const boxLog = join(home, "m/box", LOG);
  mkdirSync(join(boxLog, ".."), { recursive: true });
  writeFileSync(boxLog, `${JSON.stringify({ at: "2026-01-01T00:00:02.000Z", place: "coord", machine: null, version: "1-a", source: "coord step work", message: "box broke", stack: null, key: "k2" })}\n`);
  writeFileSync(join(home, LOG), `${JSON.stringify({ at: "2026-01-01T00:00:01.000Z", place: "hub", machine: null, version: "1-a", source: "agents", message: "hub broke", stack: null, key: "k1" })}\n`);
  const added = coord(home, ["errors", "add", "--json"], home, JSON.stringify({ source: "panel: draw", message: "Cannot read properties of undefined (reading 'repos')", stack: "TypeError: x\n    at render (panel-view.js:1)", version: "67-abc", place: "hub", key: "forged" }));
  assert.equal(added.code, 0, added.err);
  const kept = JSON.parse(added.out);
  assert.equal(kept.place, "mod", "a reported error is always the mod's");
  assert.notEqual(kept.key, "forged", "its key the hub's own");
  const r = json(home, ["errors"]);
  assert.deepEqual(r.errors.map((l) => [l.place, l.machine, l.message]), [["hub", "hub", "hub broke"], ["coord", "box", "box broke"], ["mod", null, "Cannot read properties of undefined (reading 'repos')"]]);
  assert.deepEqual(r.unread.map((u) => u.machine), ["far"], "a machine out of reach is said, not hidden");
  assert.deepEqual(r.unready, [{ machine: "bare", why: "Node isn't installed." }], "a machine not set up is named once");
  assert.ok(!readFileSync(join(home, "ssh.log"), "utf8").includes('["bare"') && !readFileSync(join(home, "hc.log"), "utf8").includes('"bare"'), "and never reached");
  assert.deepEqual(json(home, ["errors", "--machine", "box"]).errors.map((l) => l.message), ["box broke"]);
  assert.deepEqual(json(home, ["errors", "--since", "2026-01-01T00:00:01.500Z", "--limit", "1"]).errors.map((l) => l.place), ["mod"]);
  const text = coord(home, ["errors"]).out;
  assert.match(text, /mod on the user's computer \(67-abc\), panel: draw \[\w+\]: Cannot read properties/);
  assert.match(text, /Couldn't read far's log/);
  assert.match(text, /bare isn't set up \(Settings, Hub, Machines\): Node isn't installed\./);
});

test("agents read the error logs on the bus, and Coordinator's change Runbook has them check before landing; only the mod reports to them", async (t) => {
  const home = hubHome(t);
  setHub(home, { self: "hub", machines: ["hub"] });
  writeFileSync(join(home, LOG), `${JSON.stringify({ at: "2026-01-01T00:00:01.000Z", place: "hub", machine: null, version: "1-a", source: "agents", message: "hub broke", stack: null, key: "k1" })}\n`);
  const r = node(home, `const bus = await import(mod + "/hub/bus.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const { brief } = await import(mod + "/shared/shared.js");
    const run = (args, env, input) => runHere(args, { input, as: env?.COORD_AS_SLOT ?? null, methods: {} });
    console.log(JSON.stringify({
      agent: await bus.handle("demo@t1", "errors", { since: "2025-01-01" }, run),
      user: await bus.handleUser("errors", {}, (args, env, input) => runHere(args, { input, methods: {} })),
      forged: await runHere(["errors", "add"], { input: JSON.stringify({ source: "x", message: "y" }), as: "demo@t1", methods: {} }),
      tool: bus.AGENT_TOOL().description,
      brief: brief("demo", "t1"),
    }));`);
  assert.equal(JSON.parse(r.agent.stdout).errors[0].message, "hub broke");
  assert.equal(JSON.parse(r.user.stdout).errors[0].message, "hub broke");
  assert.match(r.forged.stderr, /Only the user's mod reports its errors here/);
  assert.match(r.tool, /- errors\(since\?, machine\?, limit\?\): Coordinator's error logs/);
  const { SHIPPED } = await import(join(MOD, "shared/runbook-templates.js"));
  assert.match(SHIPPED.change.items.find((x) => x.id === "errors").text, /^Read `errors` since you started building/, "Coordinator's change Runbook has it read them before landing");
});

test("the mod reports what throws in a view's draw or a click, an error a view shows in place, State it can't read, and a notice of an error, to the hub's log, each once while it repeats", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.exec = null;
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  fake.props = {};
  fake.spaces = [{ id: "sp1", folder: "/Users/u/.herdr/worktrees/coordinator/herdr-mod", machine: "m", name: "herdr-mod", status: "working" }];
  fake.agents = [{ address: "m/t2", space: "sp1", pane: "p1", status: "working", program: null }];
  t.after(() => { fake.bin = null; });
  const { default: Coordinator } = await import(join(MOD, "main.js"));
  const { guarded } = await import(join(MOD, "errors.js"));
  const { post } = await import(join(MOD, "notices.js"));
  const view = new Coordinator();
  view.init({}, { timer: { every() {}, after() {} }, spawn() {} });
  view.shown = { render: () => null.repos };
  for (let i = 0; i < 3; i++) assert.throws(() => view.render({}), TypeError, "Herdr still sees it throw");
  const click = guarded("click gd-create", async () => { throw new ReferenceError("making is not defined"); });
  await assert.rejects(click(), ReferenceError);
  post({ title: "Couldn't make the group", body: "There's no repo api.", level: "error" });
  post({ title: "Started", level: "info" });
  // A refusal a dialog shows in place, never as a notice.
  fake.props = { dialog: "group", group: null };
  const { GroupDialog } = await import(join(MOD, "group-dialog.js"));
  const cx = fakeCx();
  const dialog = new GroupDialog(null, cx);
  dialog.act(cx, "create", async () => { throw new Error("There's no repo api on the hub's list."); });
  await cx.settle();
  assert.equal(dialog.error, "There's no repo api on the hub's list.", "still shown in the dialog");
  // Reports go to the hub without being waited on.
  let got = [];
  for (let i = 0; i < 100 && got.length < 4; i++) {
    await new Promise((r) => setTimeout(r, 50));
    got = lines(join(home, LOG));
  }
  await new Promise((r) => setTimeout(r, 200));
  got = lines(join(home, LOG));
  assert.deepEqual(got.map((l) => [l.place, l.source]).sort(), [["mod", "click gd-create"], ["mod", "group dialog"], ["mod", "notice"], ["mod", "panel: draw"]], "the draw that failed three times reported once; the info notice not at all");
  assert.match(got.find((l) => l.source === "panel: draw").message, /Cannot read properties of null \(reading 'repos'\)/);
  assert.match(got.find((l) => l.source === "panel: draw").version, /^\d+-/);
  assert.equal(got.find((l) => l.source === "notice").message, "Couldn't make the group: There's no repo api.");
  assert.equal(got.find((l) => l.source === "group dialog").message, "There's no repo api on the hub's list.");
  // State the hub can't serve: the panel keeps saying it's reading the hub, and the hub's log says why.
  fake.hubState = null;
  const { followHub } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
  for (let i = 0; i < 100 && !lines(join(home, LOG)).some((l) => l.source === "hub State"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(lines(join(home, LOG)).find((l) => l.source === "hub State")?.message ?? "", /the hub's API answered 503/);
  // What it sees goes to the hub as State's replication steps: no State, and Herdr's own spaces and agents here.
  const views = join(home, ".local/state/coordinator/hub/mod-views.json");
  for (let i = 0; i < 100 && !existsSync(views); i++) await new Promise((r) => setTimeout(r, 50));
  const [seen] = JSON.parse(readFileSync(views, "utf8"));
  assert.equal(seen.state, null);
  assert.deepEqual(seen.hub, { machine: "m", online: true });
  assert.deepEqual(seen.spaces.map((x) => x.slot), ["coordinator@herdr-mod"]);
  assert.deepEqual(seen.agents, [{ space: "sp1", status: "working", program: null }]);
  assert.match(seen.version, /^\d+-/);
  const read = coord(home, ["views"]);
  assert.equal(JSON.parse(read.out)[0].hub.machine, "m", "read back on the hub, as the bus's views reads it");
});

test("a draw Herdr interrupts, which nothing catches, is reported by the next time Herdr calls in, with how State stood", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.exec = null;
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  fake.props = {};
  t.after(() => { fake.bin = null; });
  const { default: Coordinator } = await import(join(MOD, "main.js"));
  const view = new Coordinator();
  view.init({}, { timer: { every() {}, after() {} }, spawn() {} });
  // A draw that never ends, stopped as Herdr stops one: termination, which runs no catch or finally.
  view.shown = { render: () => { for (;;); } };
  assert.throws(() => runInNewContext("draw()", { draw: () => view.render({}) }, { timeout: 100 }), /timed out/);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!lines(join(home, LOG)).length, "nothing could report it as it was stopped");
  view.shown = { render: () => "drawn" };
  assert.equal(view.render({}), "drawn", "the next draw draws");
  let got = [];
  for (let i = 0; i < 100 && !got.length; i++) {
    await new Promise((r) => setTimeout(r, 50));
    got = lines(join(home, LOG));
  }
  assert.deepEqual(got.map((l) => [l.place, l.source]), [["mod", "panel: draw"]]);
  assert.match(got[0].message, /^interrupted: Herdr stopped it before it finished/);
  assert.match(got[0].message, /\n(State from the hub, Event \d+: \d+ slots|no State yet)/);
});

test("Mod sync reports only a bug in its own code to the hub's log: a line to its machine lost is said in its status, and the next tick tries again", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "dev", target: "u@dev" }] }), stderr: "" });
  // Herdr's exec on another machine, its line cut mid-call: rejected as Herdr rejects it, a plain Error.
  const rest = fake.exec;
  fake.exec = async (cmd, args, opts) => {
    if (opts?.on === "dev") throw new Error("`herdr.exec`: lost the line to dev during the call");
    return (rest ?? realExec)(cmd, args, opts);
  };
  t.after(() => Object.assign(fake, { exec: rest, hc: null, bin: null }));
  const { Syncer } = await import(join(MOD, "sync.js"));
  const lost = await new Syncer().tick({ machine: "dev", folder: "~/app/mods" });
  assert.match(lost.error, /lost the line to dev/, "said in Mod sync's status");
  // A bug: herdr-core's machines read back as JSON that isn't.
  fake.hc = async () => ({ code: 0, stdout: "{", stderr: "" });
  assert.ok((await new Syncer().tick({ machine: "dev", folder: "~/app/mods" })).error);
  for (let i = 0; i < 100 && !lines(join(home, LOG)).length; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(lines(join(home, LOG)).map((l) => [l.source, l.message.split(" ")[0]]), [["mod sync", "Expected"]], "the bug reported; the lost line not");
});

test("the panel's upkeep reports only a bug in its own code to the hub's log: a line to the hub lost mid-call is only said in its status, for the next upkeep to try again", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = [];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  // Herdr's exec on the hub, its line cut as upkeep reads coord's version there: rejected as Herdr rejects it, a plain
  // Error. The line is back for what follows, so a report would reach the hub.
  const rest = fake.exec;
  let lost = 0;
  fake.exec = async (cmd, args, opts) => {
    if (opts?.on === "m" && String(args?.[4] ?? "").includes("install-code.js\" --check") && !lost++) throw new Error("`herdr.exec`: lost the line to m during the call");
    return (rest ?? realExec)(cmd, args, opts);
  };
  t.after(() => Object.assign(fake, { exec: rest, bin: null }));
  const { upkeep, machinesStatus } = await import(join(MOD, "upkeep.js"));
  const { hub } = await import(join(MOD, "store.js"));
  await upkeep(hub());
  assert.equal(lost, 1, "the line was lost reading coord's version on the hub");
  assert.match(machinesStatus().error, /lost the line to m/, "said in upkeep's status");
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(lines(join(home, LOG)), [], "the lost line not reported");
});

test("bringing machines under the hub reports only a bug in its own code to the hub's log: a line to a machine lost mid-call is only said in that machine's state", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m", "far", "box"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  const before = fake.machines;
  fake.machines = [{ name: null, layout: "ready" }, ...["m", "far", "box"].map((name) => ({ name, layout: "ready" }))];
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: ["m", "far", "box"].map((name) => ({ name, target: `u@${name}` })) }), stderr: "" });
  // Herdr's exec on far, its line cut mid-call: rejected as Herdr rejects it, a plain Error. On box it answers nothing,
  // which the mod's own code then trips over: a bug.
  const rest = fake.exec;
  fake.exec = async (cmd, args, opts) => {
    if (opts?.on === "far") throw new Error("`herdr.exec`: lost the line to far during the call");
    if (opts?.on === "box") return undefined;
    return (rest ?? realExec)(cmd, args, opts);
  };
  t.after(() => Object.assign(fake, { exec: rest, hc: null, bin: null, machines: before }));
  const { bringUnder } = await import(join(MOD, "hub-machines.js"));
  const brought = await bringUnder(["m", "far", "box"]);
  assert.match(brought.far.error, /lost the line to far/, "said in far's state");
  assert.match(brought.box.error, /^Cannot read properties of undefined/, "said in box's state");
  for (let i = 0; i < 100 && !lines(join(home, LOG)).length; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(lines(join(home, LOG)).map((l) => [l.source, l.message.split(" (")[0]]), [["machines", "Cannot read properties of undefined"]], "the bug reported; the lost line not");
});

test("the hub's State reports what's wrong with it to the hub's log, never the hub out of reach: the panel says it's behind, and the next step tries again", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.bin = standIns(home);
  // Herdr's fetch, the hub not answering: rejected as Herdr rejects it, a plain Error naming the URL.
  const served = globalThis.fetch;
  let reachable = true;
  globalThis.fetch = async (url, init) => {
    if (!reachable && /\.hub\.test\/(state|events)/.test(String(url))) throw new Error(`fetching ${url} failed: error sending request for url (${url})`);
    return served(url, init);
  };
  t.after(() => Object.assign(fake, { bin: null, hubState: null, hubEvents: null }));
  fake.hubState = { seq: 500, imported: [], messages: [], pending: {}, seen: {}, slots: {}, agents: {}, issues: {}, docs: {}, changes: {}, hub: {} };
  const { followHub, hubStatus } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
  assert.equal(hubStatus().behind, false, "State loaded");
  // Out of reach, following Events and then loading State: behind, and nothing logged.
  reachable = false;
  await followHub(() => {});
  assert.equal(hubStatus().behind, true);
  await followHub(() => {});
  // Reachable again, its Events naming one this code doesn't know: that's logged.
  reachable = true;
  await followHub(() => {});
  assert.equal(hubStatus().behind, false, "caught up");
  fake.hubEvents = [{ seq: 501, type: "no.such.event" }];
  await followHub(() => {});
  const reported = () => lines(join(home, LOG)).filter((l) => l.source === "hub State");
  for (let i = 0; i < 100 && !reported().length; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(reported().map((l) => l.message.split(":")[0]), ["There's no Event no.such.event in this code"], "the unknown Event reported; the hub out of reach not");
});

test("State the mod can't load because Herdr's mods ran out of memory is reported saying so, one error whether the engine throws its own or null", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.bin = standIns(home);
  // Herdr's QuickJS, out of memory as it parses State's body, throws its own InternalError, or null when it can't
  // make even that.
  let thrown = null;
  const served = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const res = await served(url, init);
    if (!/\.hub\.test\/state$/.test(String(url))) return res;
    return { ok: res.ok, status: res.status, json: () => Promise.reject(thrown) };
  };
  t.after(() => {
    globalThis.fetch = served;
    Object.assign(fake, { bin: null, hubState: null, hubEvents: null });
  });
  fake.hubState = { seq: 500, imported: [], messages: [], pending: {}, seen: {}, slots: {}, agents: {}, issues: {}, docs: {}, changes: {}, hub: {} };
  const { followHub } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
  const reported = () => lines(join(home, LOG)).filter((l) => l.source === "hub State");
  for (let i = 0; i < 100 && !reported().length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(reported()[0]?.message ?? "", /^Herdr's mods ran out of memory/);
  // The same out of memory as the engine's own error is that one error, reported once in its 10 minutes.
  thrown = Object.assign(new Error("out of memory"), { name: "InternalError" });
  await followHub(() => {});
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(reported().length, 1, "the engine's own out of memory is the error already reported, never one of its own");
});

test("a refusal the hub answers a view's action with is shown there and never reported: the hub's own log has any bug behind it", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.exec = null;
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.bin = standIns(home);
  t.after(() => { fake.bin = null; });
  const { updatePr } = await import(join(MOD, "hub-issues.js"));
  const { reportError } = await import(join(MOD, "errors.js"));
  const refused = await updatePr("coordinator@nowhere").then(() => null, (e) => e);
  assert.ok(refused?.message, "the hub refused the Update");
  reportError("slot view", refused);
  reportError("slot view", new TypeError("a bug after it"));
  for (let i = 0; i < 100 && !lines(join(home, LOG)).length; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(lines(join(home, LOG)).map((l) => l.message), ["a bug after it"], "the refusal not reported; the bug is");
});

// Last in this file: it leaves its load marked as replaced, as the real reload discards it.
test("a draw Mod sync's reload of the mod stops isn't reported; one Herdr stops once a sync changed nothing still is", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "dev", target: "u@dev" }] }), stderr: "" });
  const rest = fake.exec;
  t.after(() => Object.assign(fake, { exec: rest, hc: null, bin: null }));
  const { marked } = await import(join(MOD, "errors.js"));
  const { Syncer } = await import(join(MOD, "sync.js"));
  // A draw stopped as Herdr stops one: termination, which runs no catch or finally.
  const stopped = (source) => assert.throws(() => runInNewContext("draw()", { draw: () => marked(source, () => { for (;;); }) }, { timeout: 100 }), /timed out/);
  let rsync = "";
  fake.exec = async (cmd, args, opts) => {
    if (cmd === "rsync") {
      // Herdr reloading the mod as rsync's new files land, in the middle of a draw.
      if (rsync) stopped("reload test: draw");
      return { code: 0, stdout: rsync, stderr: "" };
    }
    if (opts?.on === "dev" && String(args?.[1]).includes("version.json")) return { code: 0, stdout: 'coordinator\t{"version":999999}\n', stderr: "" };
    return (rest ?? realExec)(cmd, args, opts);
  };
  const logged = async () => {
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < 40 && !lines(join(home, LOG)).length; i++) await new Promise((r) => setTimeout(r, 50));
    return lines(join(home, LOG)).map((l) => l.source);
  };

  rsync = ">f.st...... main.js\n";
  assert.equal((await new Syncer().tick({ machine: "dev", folder: "~/m" })).error, null);
  assert.equal(marked("reload test: next draw", () => "drawn"), "drawn", "the old load's next call");
  assert.deepEqual(await logged(), [], "the reload's doing, not a bug");

  // A sync that copied nothing reloads nothing: this load runs on, and a draw Herdr stops is reported.
  rsync = "";
  assert.equal((await new Syncer().tick({ machine: "dev", folder: "~/m" })).error, null);
  stopped("too long test: draw");
  marked("too long test: next draw", () => "drawn");
  assert.deepEqual(await logged(), ["too long test: draw"]);
});
