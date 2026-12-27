// The hub's API is served only over HTTPS at its Tailscale name, with Tailscale's certificate; without Tailscale (or
// its certificates) there's none, saying why; and when its address moves, what held the old one is brought onto it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { scratch, makeHub, hubHome, makeRepo, setHub, env, node, coord, renewCert, MOD, placeOn } from "./helpers.js";
import { UNTIL } from "./until.js";

const HUB = (home) => join(home, ".local/state/coordinator/hub");
const freePort = () => new Promise((done) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => done(String(port)));
  });
});
// coord as a machine runs it (system work only), not the hub's server.
const machineCoord = (home, args) => {
  try {
    return { code: 0, out: execFileSync("node", [join(MOD, "worker/coord.js"), ...args], { env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), err: "" };
  } catch (e) {
    return { code: e.status, out: e.stdout ?? "", err: e.stderr ?? "" };
  }
};

test("the hub's API is served over HTTPS at its Tailscale name, with Tailscale's certificate, and nothing answers on plain HTTP", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = await freePort();
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const out = { made, reach: a.reach() };
    out.ok = (await fetch(made.url + "/coord", { method: "POST", headers: { authorization: "Bearer " + made.token }, body: JSON.stringify({ args: ["issue", "ls", "--json"] }) })).status;
    out.plain = await fetch("http://localhost:${port}/coord", { method: "POST", body: "{}" }).then((x) => x.status, (e) => "refused");
    out.byIp = await fetch("https://127.0.0.1:${port}/coord", { method: "POST", body: "{}" }).then((x) => x.status, (e) => e.cause?.code ?? "refused");
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.equal(r.made.url, `https://localhost:${port}`, "its Tailscale name, never an address");
  assert.equal(r.reach.url, r.made.url, "agents reach it at the same address");
  assert.equal(r.ok, 200);
  assert.equal(r.plain, "refused", "no plain HTTP");
  assert.equal(r.byIp, "ERR_TLS_CERT_ALTNAME_INVALID", "the certificate is the name's alone");
  assert.match(readFileSync(join(home, ".tailscale.log"), "utf8"), /^cert localhost$/m, "the certificate is Tailscale's, for its name");
  assert.equal(statSync(join(HUB(home), "tls/hub.key")).mode & 0o777, 0o600, "its key private");
  const asked = machineCoord(home, ["hub", "url"]);
  assert.equal(asked.code, 0, asked.err);
  assert.deepEqual(JSON.parse(asked.out), { url: `https://localhost:${port}` }, "the mod asks the hub its address through Herdr");
});

test("without Tailscale running, or with its HTTPS certificates off, the hub has no API, saying which, and keeps its token", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = await freePort();
  const before = node(home, `const a = await import(mod + "/hub/api.js"); console.log(JSON.stringify(a.newToken()));`, { COORD_API_PORT: port });
  const kept = readFileSync(join(HUB(home), "api.json"), "utf8");
  const tryAll = () => ({
    token: coord(home, ["hub", "token"]),
    url: machineCoord(home, ["hub", "url"]),
    listen: node(home, `const a = await import(mod + "/hub/api.js"); console.log(JSON.stringify(await a.listen().then(() => "listening", (e) => e.message)));`, { COORD_API_PORT: port }),
  });
  writeFileSync(join(home, ".tailscale-stopped"), "");
  const stopped = tryAll();
  for (const said of [stopped.token.err, stopped.url.err, stopped.listen]) assert.match(said, /Tailscale isn't running on the hub \(Stopped\)/);
  assert.notEqual(stopped.token.code, 0);
  assert.notEqual(stopped.url.code, 0);
  assert.equal(readFileSync(join(HUB(home), "api.json"), "utf8"), kept, "a refused token leaves the one before working");
  writeFileSync(join(home, ".tailscale-no-https"), "");
  execFileSync("rm", [join(home, ".tailscale-stopped")]);
  const noCerts = tryAll();
  for (const said of [noCerts.token.err, noCerts.url.err, noCerts.listen]) assert.match(said, /Tailscale can't get localhost a certificate: turn on HTTPS certificates/);
  assert.ok(before.token);
});

test("a renewed certificate is served to the next connection without a restart", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = await freePort();
  const held = join(home, "renewed.crt");
  const next = renewCert(held);
  const r = node(home, `
    const tls = await import("node:tls"); const { copyFileSync } = await import("node:fs");
    const serial = () => new Promise((done, fail) => { const c = tls.connect({ host: "localhost", port: ${port}, servername: "localhost" }, () => { done(c.getPeerCertificate().serialNumber); c.end(); }); c.on("error", fail); });
    const a = await import(mod + "/hub/api.js"); a.newToken(); const s = await a.listen();
    const first = await serial();
    await a.renew();
    const same = await serial();
    copyFileSync(${JSON.stringify(held)}, ${JSON.stringify(join(home, ".tailscale-next.crt"))});
    await a.renew();
    const renewed = await serial();
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ first, same, renewed }));`, { COORD_API_PORT: port });
  assert.equal(r.same, r.first, "nothing near expiry, the same certificate");
  assert.equal(BigInt(`0x${r.renewed}`), BigInt(`0x${next}`), "the renewed certificate, on the same server");
  assert.notEqual(r.renewed, r.first);
});

test("when the hub's address moves, it's recorded, paired browsers are forgotten, and a running agent's Port reaches the hub at the new one at its next call", async (t) => {
  const home = hubHome(t);
  makeRepo(home, "demo");
  setHub(home, { self: "hub", machines: ["hub"] });
  placeOn(home, "demo", "t1");
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "agents.read", agents: { "demo@t1": { machine: "hub", address: "t5", status: "working" } } });
    console.log("{}");`);
  const launch = join(home, ".local/state/coordinator/launch/demo/t1/launch.json");
  mkdirSync(join(launch, ".."), { recursive: true });
  writeFileSync(launch, JSON.stringify({ hub: { url: "http://127.0.0.1:9" }, token: "agent-token", first: "" }), { mode: 0o600 });
  writeFileSync(join(HUB(home), "agents.json"), JSON.stringify({ "demo@t1": createHash("sha256").update("agent-token").digest("hex") }));
  writeFileSync(join(HUB(home), "browsers.json"), JSON.stringify([{ sha256: "ab", paired: "then" }]));
  const port = await freePort();
  const r = node(home, `
    const { spawn } = await import("node:child_process");
    const { until } = await import(${JSON.stringify(UNTIL)});
    const { runHere } = await import(mod + "/worker/coord.js");
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const s = await a.listen(() => {}, () => true, () => ({}));
    // The agent's Port started before the hub moved, on the old address.
    const port = spawn(process.execPath, [mod + "/worker/port.js", ${JSON.stringify(launch)}], { stdio: ["pipe", "pipe", "inherit"] });
    const lines = []; let buf = "";
    port.stdout.on("data", (c) => { buf += c; for (let i; (i = buf.indexOf("\\n")) >= 0; buf = buf.slice(i + 1)) lines.push(JSON.parse(buf.slice(0, i))); });
    const ask = async (id, method, params) => { port.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n"); return until(() => lines.find((l) => l.id === id), "the Port's answer to " + method); };
    await ask(1, "initialize", { protocolVersion: "2025-06-18" });
    const call = async (id) => (await ask(id, "tools/call", { name: "send", arguments: { type: "issues", body: {} } })).result;
    const out = { before: await call(2) };
    out.moved = await runHere(["hub", "address"], { methods: {} });
    out.after = await call(3);
    out.again = await runHere(["hub", "address"], { methods: {} });
    port.kill(); s.forEach((x) => x.close());
    out.state = (await import(mod + "/worker/hub-log.js")).hubLog().state().hub.url;
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.match(r.before.content[0].text, /Couldn't reach the hub at http:\/\/127\.0\.0\.1:9/, "on the old address it can't");
  assert.equal(r.moved.code, 0, r.moved.stderr);
  assert.deepEqual(JSON.parse(r.moved.stdout), { url: `https://localhost:${port}`, was: null, moved: { hub: { rewritten: 1 } } });
  assert.equal(r.state, `https://localhost:${port}`, "recorded in State");
  assert.equal(JSON.parse(readFileSync(launch, "utf8")).hub.url, `https://localhost:${port}`);
  assert.equal(statSync(launch).mode & 0o777, 0o600, "the launch file stays private");
  assert.equal(r.after.isError, false, r.after.content[0].text);
  assert.deepEqual(JSON.parse(readFileSync(join(HUB(home), "browsers.json"), "utf8")), [], "browsers paired at the old origin pair again");
  assert.deepEqual(JSON.parse(r.again.stdout), { url: `https://localhost:${port}`, moved: false }, "nothing moved, nothing done");
  assert.ok(existsSync(launch));
});
