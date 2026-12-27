// What Coordinator relies on from herdr-core, checked against the real one (`mise run herdr-core-check`): each hc
// call Coordinator makes, run the way it runs it, and what comes back held to the fields and behavior its code
// reads. Tests answer with stand-ins of what we believe herdr-core does; this is where that belief meets the real
// thing. `--layout` checks the layout's calls alone, `--link` a machine's link dropping alone (between two cores of its
// own in a scratch folder), each recording nothing. It acts only on terminals it starts itself (labelled coord.check), here and on each connected machine, and
// ends and removes every one, whatever happens; and, as the hub does for a machine whose login has ended, it restarts
// each connected machine's core from an SSH login, which keeps every terminal running. On a full pass it records hc's version (herdr-core-checked.json),
// which app-check holds the installed hc to (`--stale`).

import { execFile, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { HC, api } from "../mods/coordinator/worker/hc.js";
import { arranged } from "../mods/coordinator/hub/slot-tab.js";

const CHECKED = join(dirname(fileURLToPath(import.meta.url)), "herdr-core-checked.json");
const version = () => {
  const r = spawnSync(HC(), ["--version"], { encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  return r.stdout.trim().split(/\s+/).pop();
};

if (process.argv[2] === "--stale") {
  const have = version();
  const want = JSON.parse(readFileSync(CHECKED, "utf8")).hc;
  if (!have) {
    console.error(`herdr-core isn't installed here (no hc at ${HC()}); Coordinator was checked against ${want}.`);
    process.exit(1);
  }
  if (have !== want) {
    console.error(`herdr-core is ${have}, checked against ${want}: run mise run herdr-core-check`);
    process.exit(1);
  }
  console.log(`herdr-core ${have}: checked`);
  process.exit(0);
}

const ID = `check-${randomBytes(4).toString("hex")}`;
const LABEL = `coord.check=${ID}`;
// A program that reports the state=<word> (and :msg=<base64>) in each line it's sent as its status (herdr-core's OSC
// 7501), as Claude Code reports its own; herdr-core wraps what's sent into a working terminal from another in <hc from="t7">…</hc>.
const REPORTER = ["sh", "-c", `while read -r l; do printf '\\033]7501;%s\\007' "$(printf %s "$l" | sed -n 's/.*\\(state=[a-z]*\\(:msg=[A-Za-z0-9+=]*\\)\\{0,1\\}\\).*/\\1/p')"; done`];
const started = new Set();
const results = [];

const hc = (args, input) => {
  const r = spawnSync(HC(), args, { encoding: "utf8", input, timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
  return { code: r.status, out: r.stdout ?? "", err: (r.stderr ?? "") + (r.error ? String(r.error) : "") };
};
const json = (args) => {
  const r = hc(args);
  if (r.code !== 0) throw new Error(`hc ${args.join(" ")} exited ${r.code}: ${(r.err || r.out).trim()}`);
  return JSON.parse(r.out);
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// The fields `spec` names, each a type ("string", "number", "object", "array", "null", or several as "number|null")
// or a nested spec; what's missing or of another type, said by its path.
function shape(value, spec, at = "") {
  const out = [];
  for (const [k, want] of Object.entries(spec)) {
    const v = value?.[k];
    const path = at ? `${at}.${k}` : k;
    if (typeof want === "object") {
      if (v === null || typeof v !== "object") out.push(`${path} is ${v === undefined ? "missing" : JSON.stringify(v)}, not an object`);
      else out.push(...shape(v, want, path));
      continue;
    }
    const is = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
    if (!want.split("|").includes(is)) out.push(`${path} is ${v === undefined ? "missing" : `${is} ${JSON.stringify(v)?.slice(0, 60)}`}, not ${want}`);
  }
  return out;
}

// One call: `run` returns what differs (a list), or throws; `skip` says why it went unchecked.
async function check(call, readBy, run) {
  let problems;
  try {
    problems = await run();
  } catch (e) {
    problems = [e.message];
  }
  if (typeof problems === "string") return results.push({ call, readBy, skip: problems });
  results.push({ call, readBy, problems });
}

// Every line hc events --json gives (filtered to this check's terminals), as it arrives.
function follow() {
  const child = spawn(HC(), ["events", "--json", "--label", LABEL], { stdio: ["ignore", "pipe", "ignore"] });
  const lines = [];
  createInterface({ input: child.stdout }).on("line", (l) => lines.push(l));
  const waitFor = async (test, ms = 8000) => {
    for (const until = Date.now() + ms; Date.now() < until; await pause(100)) {
      const found = lines.map((l) => JSON.parse(l)).find(test);
      if (found) return found;
    }
    return null;
  };
  return { lines, waitFor, stop: () => child.kill() };
}

const TERMINAL = { address: "string", cwd: "string", labels: "object", pid: "number|null", state: "string", turn: "number", status: "object|null", status_ms: "number|null" };
// Started in a folder named whole, as Coordinator names a slot's worktree on its machine.
const homeOn = (on) => (on ? hc(["exec", "--on", on, "--timeout", "30", "--", "sh", "-c", 'printf %s "$HOME"']).out : homedir());
const startScratch = (on, argv = REPORTER, more = []) => {
  const r = json(["run", "--json", "--bg", "--keep", "--no-parent", ...(on ? ["--on", on] : []), "--cwd", homeOn(on), "--label", LABEL, ...more, "--", ...argv]);
  if (typeof r.address === "string") started.add(r.address);
  return r;
};
const listed = (address) => json([]).terminals.find((t) => t.address === address);

function cleanUp() {
  for (const address of started) {
    hc(["kill", address]);
    hc(["rm", address]);
  }
  started.clear();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (cleanUp(), process.exit(130)));

// The layout's calls (hub/slot-tab.js), on `machine` (null here): writes only a document of this check's own, deleted
// after; the app's own is only read.
async function layout(machine) {
  const where = machine ? ` on ${machine}` : "";
  const name = `coord-${ID}`;
  const refused = (f) => {
    try {
      f();
      return null;
    } catch (e) {
      return e.kind ?? e.message;
    }
  };
  await check(`hc connect: doc.get, doc.set${where}, a stale version refused as a conflict`, "slot-tab.js arrange", () => {
    const out = [];
    const get = () => api("doc.get", { name, on: machine });
    try {
      const none = get();
      out.push(...shape(none, { value: "null", version: "number" }));
      out.push(...shape(api("doc.set", { name, on: machine, version: none.version, value: { a: [1] } }), { version: "number" }));
      const now = get();
      if (JSON.stringify(now.value) !== '{"a":[1]}' || now.version <= none.version) out.push(`read back ${JSON.stringify(now)}`);
      const kind = refused(() => api("doc.set", { name, on: machine, version: none.version, value: { a: [2] } }));
      if (kind !== "conflict") out.push(`a stale write gave ${JSON.stringify(kind)}, not conflict`);
      if (JSON.stringify(get().value) !== '{"a":[1]}') out.push("a stale write was kept");
    } finally {
      api("doc.set", { name, on: machine, version: get().version, value: null });
    }
    return out;
  });
  await check(`the Herdr app's layout${where}: herdr-app, in the shape slot-tab.js arranges`, "slot-tab.js arranged", () => {
    const { value } = api("doc.get", { name: "herdr-app", on: machine });
    return arranged(value, { space: "sp", tab: "tb", folder: "/", upper: "t-a", lower: "t-b", running: new Set() }) ? [] : ["it's in another shape"];
  });
}

async function here() {
  let t;
  await check("hc run --json --bg --keep --no-parent --cwd --label", "slot-tab.js run", () => {
    const r = startScratch(null, REPORTER, ["--label", "k=v"]);
    t = r.address;
    return [...shape(r, { address: "string" }), ...(/^t\w+$/.test(t ?? "") ? [] : [`address ${t} isn't this machine's (t…)`])];
  });
  if (!t) return;

  await check("hc run --json (refused): its reason, JSON on stderr", "slot-tab.js run", () => {
    const r = hc(["run", "--json", "--bg", "--no-parent", "--cwd", `/nonexistent-${ID}`, "--", "true"]);
    if (r.code === 0) {
      const a = JSON.parse(r.out).address;
      if (a) started.add(a);
      return ["a folder that isn't there was started in"];
    }
    return shape(JSON.parse(r.err), { error: { message: "string" } });
  });

  await check("hc (no command)", "server.js agentKeeper and inSlots, slot-tab.js listing, coord stats", () => {
    const all = json([]);
    const mine = all.terminals?.find((x) => x.address === t);
    if (!mine) return [`${t} isn't in terminals`];
    return [
      ...shape(all, { terminals: "array", machines: "array" }),
      ...(all.machines ?? []).flatMap((m, i) => shape(m, { name: "string", state: "string" }, `machines[${i}]`)),
      ...shape(mine, { ...TERMINAL, pid: "number" }),
      ...(mine.labels?.["coord.check"] === ID && mine.labels?.k === "v" ? [] : ["its labels aren't the ones it was started with"]),
    ];
  });

  await check("hc get --json", "work.js watchStart, coord session", () => {
    const g = json(["get", t, "--json"]);
    return [...shape(g, { ...TERMINAL, pid: "number", exit_code: "number|null" }), ...(g.state === "live" ? [] : [`state is ${g.state}, not live`])];
  });

  await check("hc label k=v, k=", "land.js, server.js stages, throttle.js, records.js", () => {
    hc(["label", t, "coord.x=1", "coord.y=two words"]);
    const set = json(["get", t, "--json"]).labels;
    hc(["label", t, "coord.x="]);
    const removed = json(["get", t, "--json"]).labels;
    return [
      ...(set["coord.x"] === "1" && set["coord.y"] === "two words" ? [] : [`set: labels are ${JSON.stringify(set)}`]),
      ...("coord.x" in removed ? ["coord.x= didn't remove it"] : []),
    ];
  });

  const events = follow();
  await check("hc events --json: the snapshot", "server.js followTurns", async () => {
    const snap = await events.waitFor((j) => Array.isArray(j.terminals));
    if (!snap) return ["no snapshot line with terminals"];
    const mine = snap.terminals.find((x) => x.address === t);
    return mine ? shape(mine, { address: "string", turn: "number", status: "object|null", status_ms: "number|null" }) : [`${t} isn't in the snapshot`];
  });

  await check("hc send", "messages.js, throttle.js, console.js", async () => {
    const r = hc(["send", t, "state=working"]);
    if (r.code !== 0) return [`exited ${r.code}: ${(r.err || r.out).trim()}`];
    await pause(500);
    const g = json(["get", t, "--json"]);
    return shape(g, { status: { state: "string" }, status_ms: "number" }).concat(g.status?.state === "working" ? [] : ["the text never reached the program"]);
  });

  await check("hc events --json: a status event", "server.js followTurns", async () => {
    const e = await events.waitFor((j) => j.method === "event" && j.params?.type === "status");
    return e ? shape(e.params, { terminal: "string", type: "string", data: { status: { state: "string" } } }) : ["no status event as the program reported working"];
  });

  await check("hc send --if working (working)", "messages.js sendArgs", async () => {
    const r = hc(["send", "--if", "working", t, "state=working"]);
    return r.code === 0 ? [] : [`refused while working: ${(r.err || r.out).trim()}`];
  });

  await check("hc events --json: a turn event, as working ends", "server.js followTurns", async () => {
    hc(["send", t, "state=done"]);
    const e = await events.waitFor((j) => j.method === "event" && j.params?.type === "turn");
    if (!e) return ["no turn event as the program left working"];
    return [...shape(e.params, { terminal: "string", data: { turn: "number", state: "string" } }), ...(e.params.data.turn === 1 ? [] : [`turn is ${e.params.data.turn}, not 1 after its first working ended`])];
  });

  await check("hc (no command): turn and status", "server.js inSlots, remindAll", () => {
    const mine = listed(t);
    return [...(mine?.turn === 1 ? [] : [`turn is ${mine?.turn}, not 1`]), ...(mine?.status?.state === "done" ? [] : [`status is ${JSON.stringify(mine?.status)}, not done`])];
  });

  await check("hc (no command): records, a program's reports by id", "server.js inSlots: what an agent at rest still runs", async () => {
    const r = startScratch(null, ["sh", "-c", "printf '\\033]7501;state=done:app=check\\007\\033]7501;state=working:app=check:id=job1\\007'; sleep 60"]);
    await pause(500);
    const mine = listed(r.address);
    return shape(mine, { status: { state: "string" }, records: { job1: { state: "string" } } }).concat(mine?.status?.state === "done" && mine.records?.job1?.state === "working" ? [] : [`status ${JSON.stringify(mine?.status)}, records ${JSON.stringify(mine?.records)}`]);
  });

  await check("hc send --if working (not working)", "messages.js sendArgs: nothing typed outside a working turn", () => {
    const r = hc(["send", "--if", "working", t, `not-typed-${ID}`]);
    const text = json(["read", t, "--json"]).text ?? "";
    return [...(r.code === 0 ? ["it succeeded while done"] : []), ...(text.includes(`not-typed-${ID}`) ? ["it typed anyway"] : [])];
  });

  await check("hc send while done, its status read first", "watcher.js clear: /clear typed in once the agent's turn is over (--if takes idle or working, never done)", async () => {
    if (listed(t)?.status?.state !== "done") return [`status is ${JSON.stringify(listed(t)?.status)}, not done`];
    const r = hc(["send", t, `if-done-${ID}`]);
    await pause(300);
    const text = json(["read", t, "--json"]).text ?? "";
    return [...(r.code === 0 ? [] : [`refused while done: ${(r.err || r.out).trim()}`]), ...(text.includes(`if-done-${ID}`) ? [] : ["it wasn't typed"])];
  });
  events.stop();

  await check("hc wait --timeout: back once the program stops working", "work.js idle (relogin)", async () => {
    hc(["send", t, "state=working"]);
    await pause(500);
    // A message typed into the terminal this check runs in ends the wait too (reason message), so it waits again, as idle does.
    const waited = async () => {
      for (;;) {
        const said = await new Promise((resolve) => execFile(HC(), ["wait", t, "--json", "--timeout", "30"], (e, out, err) => resolve(out.trim() || err.trim() || String(e))));
        const state = listed(t)?.status?.state;
        let reason = said;
        try {
          reason = JSON.parse(said).reason;
        } catch {}
        if (reason !== "message") return { reason, state };
      }
    };
    const waiting = waited();
    await pause(1000);
    hc(["send", t, "state=done"]);
    const ended = await Promise.race([waiting, pause(15_000).then(() => null)]);
    if (!ended) return ["it didn't come back as the program stopped working"];
    return [
      ...(ended.state === "working" ? [`it came back while the program still worked, its reason ${ended.reason}`] : []),
      ...(listed(t)?.status?.state === "done" ? [] : [`status is ${JSON.stringify(listed(t)?.status)}, not done`]),
    ];
  });

  await check("hc read --json", "work.js whyEnded", () => {
    const r = json(["read", t, "--json"]);
    return [...shape(r, { text: "string" }), ...(r.text.includes("state=working") ? [] : ["what was sent isn't in its text"])];
  });

  await check("hc send while blocked: refused, its kind on stderr as JSON", "server.js deliver: a blocked agent's message held, never logged as an error", async () => {
    hc(["send", t, "state=blocked"]);
    await pause(500);
    const r = hc(["send", t, `not-typed-${ID}`]);
    let kind = null;
    try {
      kind = JSON.parse(r.err).error?.kind;
    } catch {}
    hc(["send", "--force", t, "state=done"]);
    return [...(r.code === 0 ? ["it typed into a blocked program"] : []), ...(kind === "blocked" ? [] : [`its refusal's kind is ${JSON.stringify(kind)}, not blocked: ${r.err.trim()}`])];
  });

  await check("hc (no command): a failed turn's status, with what its program says of it; text sent then is taken", "server.js slotAgents (said, at), feature-limit.js", async () => {
    const says = `You've hit it ${ID}`;
    hc(["send", t, `state=error:msg=${Buffer.from(says).toString("base64")}`]);
    await pause(500);
    const mine = listed(t);
    const r = hc(["send", t, "state=done"]);
    return [...shape(mine, { status: { state: "string", msg: "string" }, status_ms: "number" }), ...(mine?.status?.state === "error" && mine.status.msg === says ? [] : [`status is ${JSON.stringify(mine?.status)}`]), ...(r.code === 0 ? [] : [`refused after an error: ${(r.err || r.out).trim()}`])];
  });

  await check("hc keys 2", "feature-limit.js: the row of Claude Code's limit menu that waits", async () => {
    const before = json(["read", t, "--json"]).text ?? "";
    const r = hc(["keys", t, "2"]);
    await pause(300);
    const after = json(["read", t, "--json"]).text ?? "";
    hc(["keys", t, "enter"]);
    return [...(r.code === 0 ? [] : [`exited ${r.code}: ${(r.err || r.out).trim()}`]), ...(after.trimEnd() !== before.trimEnd() && after.trimEnd().endsWith("2") ? [] : ["the key wasn't pressed"])];
  });

  await check("hc keys esc", "throttle.js", () => {
    const r = hc(["keys", t, "esc"]);
    return r.code === 0 ? [] : [`exited ${r.code}: ${(r.err || r.out).trim()}`];
  });

  await check("hc kill", "work.js closeSpace and watchStart, throttle.js", async () => {
    const r = hc(["kill", t]);
    if (r.code !== 0) return [`exited ${r.code}: ${(r.err || r.out).trim()}`];
    await pause(300);
    const g = json(["get", t, "--json"]);
    return [...shape(g, { state: "string", exit_code: "number|null" }), ...(g.state === "finished" ? [] : [`state is ${g.state}, not finished`])];
  });

  await check("hc (no command) and hc ls: a finished terminal left out, only counted", "slot-tab.js listing, server.js agentKeeper: what's listed runs", () => {
    const has = (l) => l.terminals.some((x) => x.address === t);
    return [json([]), json(["ls", "--json"])].flatMap((l, i) => [
      ...shape(l, { hidden_finished: "number" }, i ? "ls" : ""),
      ...(has(l) ? [`${i ? "hc ls" : "hc"} lists it`] : []),
      ...(l.hidden_finished > 0 ? [] : [`${i ? "hc ls" : "hc"} doesn't count it`]),
    ]);
  });

  await check("terminal.list with all: a finished terminal, its labels kept", "slot-tab.js everyTerminal, work.js openWatcher", () => {
    const mine = api("terminal.list", { all: true }).terminals.find((x) => x.address === t);
    if (!mine) return [`${t} isn't in terminals`];
    return [
      ...shape(mine, TERMINAL),
      ...(mine.state === "finished" ? [] : [`state is ${mine.state}, not finished`]),
      ...(mine.labels?.["coord.check"] === ID ? [] : ["its labels went as it finished"]),
    ];
  });

  await check("hc send to a finished terminal: refused, its kind on stderr as JSON", "server.js deliver: a message to an agent that just ended kept for its next, never logged as an error", () => {
    const r = hc(["send", t, `not-typed-${ID}`]);
    let kind = null;
    try {
      kind = JSON.parse(r.err).error?.kind;
    } catch {}
    return [...(r.code === 0 ? ["it typed into a finished terminal"] : []), ...(kind === "finished" ? [] : [`its refusal's kind is ${JSON.stringify(kind)}, not finished: ${r.err.trim()}`])];
  });

  await check("hc rm", "server-link.js ready, work.js openWatcher", () => {
    hc(["rm", t]);
    started.delete(t);
    return hc(["get", t, "--json"]).code === 0 ? ["still there after rm"] : [];
  });

  await check("hc run --keep: a program lost to a signal leaves a live shell in its place, its labels kept", "server.js lostAgents, work.js recover", async () => {
    const r = startScratch(null, ["sleep", "600"], ["--label", "coord.agent=1"]);
    const k = r.address;
    await pause(300);
    const pid = listed(k)?.pid;
    if (!pid) return [`${k} has no pid`];
    process.kill(pid, "SIGKILL");
    let g = null;
    for (let i = 0; i < 50 && !(g?.foreground && !g.argv?.includes("sleep")); i++) {
      await pause(200);
      g = listed(k);
    }
    const out = [
      ...shape(g, { ...TERMINAL, keep: "boolean", argv: "array", foreground: { pid: "number" } }),
      ...(g?.state === "live" ? [] : [`state is ${g?.state}, not live`]),
      ...(g?.keep === true ? [] : ["keep isn't true"]),
      ...(g?.argv?.includes("sleep") ? ["argv is still the lost program's"] : []),
      ...(g?.labels?.["coord.agent"] === "1" ? [] : ["its labels went with its program"]),
      ...(g?.foreground?.pid === g?.pid ? [] : ["the shell isn't alone in it"]),
    ];
    hc(["kill", k]);
    await pause(300);
    const ended = json(["get", k, "--json"]).state;
    return [...out, ...(ended === "finished" ? [] : [`hc kill left it ${ended}, not finished`])];
  });

  await check("hc run --name, get and rm by name", "server-link.js ready", async () => {
    const name = `coord-${ID}`;
    const r = hc(["run", "--bg", "--no-parent", "--no-notify", "--name", name, "--label", LABEL, "--", "sleep", "600"]);
    if (r.code !== 0) return [`run exited ${r.code}: ${(r.err || r.out).trim()}`];
    const g = json(["get", name, "--json"]);
    started.add(g.address);
    hc(["kill", name]);
    await pause(300);
    hc(["rm", name]);
    const gone = hc(["get", name, "--json"]).code !== 0;
    if (gone) started.delete(g.address);
    return [...shape(g, { address: "string", name: "string" }), ...(gone ? [] : ["still there after rm by name"])];
  });
}

async function on(machine, target) {
  await check(`hc exec --on ${machine}`, "machines.js: coord on a machine", () => {
    const r = hc(["exec", "--on", machine, "--timeout", "30", "--", "sh", "-c", "printf 'out\\n'; echo err >&2; exit 3"]);
    return [...(r.out === "out\n" ? [] : [`stdout is ${JSON.stringify(r.out)}, not exactly what it wrote`]), ...(r.err.includes("err") ? [] : ["stderr lost"]), ...(r.code === 3 ? [] : [`exit ${r.code}, not its 3`])];
  });

  await check(`hc exec -i --on ${machine}`, "machines.js: input piped to coord there", () => {
    const r = hc(["exec", "-i", "--on", machine, "--timeout", "30", "--", "cat"], `piped ${ID}\n`);
    return r.code === 0 && r.out === `piped ${ID}\n` ? [] : [`exit ${r.code}, stdout ${JSON.stringify(r.out)}`];
  });

  let t;
  await check(`hc run --on ${machine}`, "slot-tab.js run, work.js addressOn", () => {
    t = startScratch(machine).address;
    return t?.startsWith(`${machine}/`) ? [] : [`address ${t}, not ${machine}/…`];
  });
  if (!t?.startsWith(`${machine}/`)) return;

  await check(`hc (no command): ${machine}'s terminals`, "server.js onAgentMachine, slot-tab.js onMachine", () => {
    const mine = listed(t);
    return mine ? [...shape(mine, { ...TERMINAL, pid: "number" }), ...(mine.labels?.["coord.check"] === ID ? [] : ["its labels are missing"])] : [`${t} isn't in terminals`];
  });

  await check(`hc server restart from an SSH login on ${machine}: its terminals kept, what it starts given that login`, "machines.js restartCore, work.js restartLogin, throttle.js login", async () => {
    const restart = `hc=$(command -v hc || echo "$HOME/.local/bin/hc"); exec "$hc" server restart`;
    const r = spawnSync("ssh", ["-o", "BatchMode=yes", target, `sh -c '${restart}'`], { encoding: "utf8", timeout: 120_000 });
    if (r.status !== 0) return [`ssh ${target} … hc server restart exited ${r.status}: ${(r.stderr || r.stdout || String(r.error)).trim()}`];
    let user = null;
    for (const until = Date.now() + 30_000; user === null && Date.now() < until; await pause(500)) {
      const e = hc(["exec", "--on", machine, "--timeout", "30", "--", "id", "-un"]);
      if (e.code === 0) user = e.out.trim();
    }
    return [...(user && !/^\d+$/.test(user) ? [] : [`id -un there gives ${JSON.stringify(user)}, not a name`]), ...(listed(t)?.state === "live" ? [] : [`${t} didn't keep running`])];
  });

  await check(`hc get, label, send, kill, rm on ${machine}/…`, "work.js, messages.js, land.js", async () => {
    const out = [];
    hc(["label", t, "coord.x=1"]);
    if (json(["get", t, "--json"]).labels?.["coord.x"] !== "1") out.push("label didn't set");
    if (hc(["send", t, "state=working"]).code !== 0) out.push("send failed");
    await pause(500);
    if (json(["get", t, "--json"]).status?.state !== "working") out.push("send didn't reach the program");
    if (hc(["kill", t]).code !== 0) out.push("kill failed");
    await pause(300);
    hc(["rm", t]);
    if (hc(["get", t, "--json"]).code === 0) out.push("still there after rm");
    else started.delete(t);
    return out;
  });
}

// A machine whose link drops: its terminals leave the listing and what names them is refused as unavailable, then they're
// back at the same addresses. One whose link stalls (its process stopped, not ended) is still listed as connected, its
// terminals left out, and nothing asked of it is answered until it moves again. Between two cores of this check's own, each with a home and session in a scratch folder.
async function link() {
  const dir = mkdtempSync(join(tmpdir(), "hcl-"));
  const core = (name) => {
    const home = join(dir, name);
    mkdirSync(join(home, "r"), { recursive: true });
    const { HC_TERMINAL_ID: _t, HC_SOCKET: _s, ...rest } = process.env;
    const env = { ...rest, HOME: home, HC_SESSION: name, XDG_RUNTIME_DIR: join(home, "r"), XDG_STATE_HOME: join(home, "s"), XDG_DATA_HOME: join(home, "d"), XDG_CONFIG_HOME: join(home, "c"), XDG_CACHE_HOME: join(home, "k") };
    const run = (...args) => spawnSync(HC(), args, { encoding: "utf8", env, timeout: 30_000 });
    return { home, env, run, list: () => JSON.parse(run("--json").stdout) };
  };
  const [near, far] = [core("a"), core("b")];
  const [via, down, pids] = ["via", "down", "pids"].map((f) => join(dir, f));
  const set = Object.entries(far.env).filter(([k]) => /^(HOME|HC_SESSION|XDG_\w+)$/.test(k)).map(([k, v]) => `${k}='${v}'`).join(" ");
  writeFileSync(via, `#!/bin/sh\n[ -e '${down}' ] && exit 255\necho $$ >> '${pids}'\nunset HC_TERMINAL_ID HC_SOCKET\nexport ${set}\nexec sh -c "$1"\n`);
  chmodSync(via, 0o755);
  try {
    await check("hc (no command), send, get: a machine whose link drops and returns, then stalls", "server.js awayAgents, silentAgents, hasEnded, messages.js", async () => {
      const t = JSON.parse(far.run("run", "--json", "--bg", "--keep", "--", ...REPORTER).stdout).address;
      const added = near.run("machine", "add", "--via", via, "--name", "far", "--install");
      if (added.status !== 0) return [`machine add exited ${added.status}: ${added.stderr.trim()}`];
      const address = `far/${t}`;
      const now = () => {
        const l = near.list();
        return { state: l.machines.find((m) => m.name === "far")?.state, listed: l.terminals.some((x) => x.address === address) };
      };
      const until = async (state) => {
        for (let i = 0; i < 60 && now().state !== state; i++) await pause(500);
        return now();
      };
      const is = (at, got, state, listed) => (got.state === state && got.listed === listed ? [] : [`${at}: ${JSON.stringify(got)}, not ${JSON.stringify({ state, listed })}`]);
      const out = is("linked", await until("connected"), "connected", true);
      writeFileSync(down, "");
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        try {
          process.kill(Number(pid));
        } catch {}
      }
      out.push(...is("dropped", await until("unreachable"), "unreachable", false));
      const kind = JSON.parse(near.run("send", address, "hello").stderr || "{}").error?.kind;
      if (kind !== "unavailable") out.push(`send while dropped: ${kind}, not unavailable`);
      rmSync(down);
      out.push(...is("back", await until("connected"), "connected", true));
      const line = Number(readFileSync(pids, "utf8").trim().split("\n").pop());
      const get = (at) => {
        const r = spawnSync(HC(), ["get", at, "--json"], { encoding: "utf8", env: near.env, timeout: 2000 });
        return r.error?.code === "ETIMEDOUT" ? "no answer" : r.status === 0 ? JSON.parse(r.stdout).state : JSON.parse(r.stderr).error?.kind;
      };
      const says = (at, got, want) => (got === want ? [] : [`hc get, ${at}: ${got}, not ${want}`]);
      process.kill(line, "SIGSTOP");
      try {
        out.push(...is("stalled", now(), "connected", false), ...says("stalled", get(address), "no answer"));
      } finally {
        process.kill(line, "SIGCONT");
      }
      await pause(500);
      out.push(...is("moving again", now(), "connected", true), ...says("moving again", get(address), "live"), ...says("one that isn't there", get("far/tzzz"), "not_found"));
      far.run("kill", t);
      await pause(500);
      return [...out, ...is("ended", now(), "connected", false), ...says("ended", get(address), "finished")];
    });
  } finally {
    near.run("machine", "rm", "far");
    for (const c of [near, far]) {
      for (const x of c.list().terminals.filter((x) => !x.address.includes("/"))) c.run("kill", x.address);
      c.run("server", "stop");
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const only = ["--layout", "--link"].find((x) => x === process.argv[2]) ?? null;
const hcVersion = version();
if (!hcVersion) {
  console.error(`herdr-core isn't installed here (no hc at ${HC()}).`);
  process.exit(1);
}
let machines = [];
try {
  await check("hc machine ls --json", "sync.js, zed.js, bootstrap.js, machines.js", () => {
    const r = json(["machine", "ls", "--json"]);
    machines = r.machines ?? [];
    return [...shape(r, { machines: "array" }), ...machines.flatMap((m, i) => shape(m, { name: "string", state: "string", target: "string" }, `machines[${i}]`))];
  });
  const connected = machines.filter((m) => m.state === "connected");
  if (only !== "--link") for (const m of [null, ...connected.map((m) => m.name)]) await layout(m);
  if (only !== "--layout") await link();
  if (!only) await here();
  if (!connected.length) results.push({ call: "hc exec --on, run --on", readBy: "machines.js, work.js", skip: "no other machine is connected" });
  if (!only) for (const m of connected) await on(m.name, m.target);
} finally {
  cleanUp();
}

let failed = 0;
for (const r of results) {
  if (r.skip) console.log(`skip  ${r.call}: ${r.skip}`);
  else if (!r.problems.length) console.log(`ok    ${r.call}`);
  else {
    failed++;
    console.log(`FAIL  ${r.call} (read by ${r.readBy})`);
    for (const p of r.problems) console.log(`        ${p}`);
  }
}
if (failed) {
  console.log(`\nherdr-core ${hcVersion}: ${failed} call${failed > 1 ? "s" : ""} differ from what Coordinator relies on.`);
  process.exit(1);
}
if (only) process.exit(0);
writeFileSync(CHECKED, `${JSON.stringify({ hc: hcVersion }, null, 2)}\n`);
console.log(`\nherdr-core ${hcVersion}: everything Coordinator relies on holds; recorded in ${CHECKED}.`);
