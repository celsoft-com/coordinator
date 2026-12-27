// The hub's API, over HTTPS at the hub's Tailscale name (tailnet.js): the user's mod calls /coord with the user's token,
// and each agent's Port calls /bus with the agent's own (start.js). The hub keeps only tokens' hashes (hub/api.json,
// hub/agents.json); `coord hub token` makes a new user token, printed once for the mod that asked, and the one
// before stops working. A call runs one coord command, as the user or as the agent's slot: a quick one in this
// server, the rest in a process of their own; it answers the output and exit code. Run by Node, never loaded by
// the mod.

import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:https";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { HUB } from "../worker/issues.js";
import { hubLog } from "../worker/hub-log.js";
import { Refusal } from "../worker/refusal.js";
import { slotOfToken } from "../worker/start.js";
import { handle as ask, handleUser, AGENT_TOOL, USER_TOOL } from "./bus.js";
import { takeDue, REMINDING } from "../worker/reminders.js";
import { mcpAnswer } from "../worker/port.js";
import * as pages from "./pages.js";
import { live } from "../worker/install-code.js";
import { slowOf, quickOf } from "./features.js";
import { tailnet, certify, credentials } from "./tailnet.js";

const FILE = () => join(HUB, "api.json");
export const PORT = 7787;
// coord's files in the current Version (install-code.js), for the processes this server starts.
const COORD = () => live("worker/coord.js");
const HUB_RUN = () => live("hub/hub-run.js");
const BODY_MAX = 4 * 1024 * 1024;

const sha = (text) => createHash("sha256").update(text).digest();
const kept = () => {
  try {
    return JSON.parse(readFileSync(FILE(), "utf8"));
  } catch {
    return null;
  }
};

const urlOf = (port) => `https://${tailnet().name}:${port}`;

// How an agent reaches the hub's API ({ url }), or null while the hub has none; refused without Tailscale.
export function reach() {
  const k = kept();
  return k ? { url: urlOf(k.port ?? PORT) } : null;
}

// A new token for the user's mod: { url, token }, the token printed only now. The one before stops working.
export function newToken() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't the hub.", 6);
  const token = randomBytes(32).toString("hex");
  const port = kept()?.port ?? Number(process.env.COORD_API_PORT || PORT);
  mkdirSync(HUB, { recursive: true });
  const url = urlOf(port);
  writeFileSync(FILE(), `${JSON.stringify({ port, token_sha256: sha(token).toString("hex") }, null, 2)}\n`, { mode: 0o600 });
  return { url, token };
}

// Whether a request carries the user's token.
export function allowed(header) {
  const want = kept()?.token_sha256;
  const got = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  if (!want || !got) return false;
  return timingSafeEqual(Buffer.from(want, "hex"), sha(got));
}

// The commands the hub's server answers itself: quick, and only this machine's own files and herdr-core. The
// rest (landing, reaching machines, gh, Claude drafting an issue, installing skills) run in a process of their
// own, so a slow one never holds up the server.
const QUICK = new Set(["catalog", "send", "log", "inbox", "seen", "ls", "issue", "doc", "plan", "stage", "slot", "changes", "profiles", "repo", "repos", "throttle", "status", "paused", "feature", "secrets"]);
export const quick = (args) =>
  QUICK.has(args[0]) &&
  !(args[0] === "issue" && ["draft", "start"].includes(args[1])) &&
  !(args[0] === "feature" && (args.includes("--action") ? !quickOf(args[1], args[args.indexOf("--action") + 1]) : slowOf(args[1]))) &&
  !(args[0] === "doc" && args.includes("--from-slot")) &&
  !(args[0] === "slot" && ["receive", "resume", "shell", "lose", "close", "wake", "move", "new"].includes(args[1])) &&
  !(args[0] === "repo" && args[1] === "set") &&
  !(args[0] === "throttle" && args[1] === "bring") &&
  !(args[0] === "repos" && ["add", "tied"].includes(args[1])) &&
  !(args[0] === "repos" && args[1] === "rm" && args.includes("--decided"));

// One coord command for the API: { code, stdout, stderr }. A quick one is answered here, in this server, with its
// own `methods`; the rest run in a process of their own.
export async function answer(args, input, as = null, methods = null) {
  if (methods && quick(args)) {
    const { runHere } = await import("../worker/coord.js");
    return runHere(args, { input, as, methods });
  }
  return runCoord(args, input, as ? { COORD_AS_SLOT: as } : {});
}

// One of the hub's commands run in a process of its own (hub-run.js): { code, stdout, stderr }.
export function runCoord(args, input, env = {}) {
  return new Promise((resolve) => {
    // From the home folder, so no slot is worked out from where the server happens to run.
    const child = execFile(process.execPath, [HUB_RUN(), ...args], { cwd: homedir(), env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "", ...env }, maxBuffer: 16 * 1024 * 1024, timeout: 600_000 }, (e, stdout, stderr) =>
      resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

// The hub's page around a document to a paired browser; the pairing page to any other, which asks every Coordinator
// for a code (State's pairingAsked) and comes back here once paired. No other site may frame it.
function page(req, res) {
  const html = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'", ...headers });
    res.end(body);
  };
  if (!pages.paired(req.headers.cookie)) {
    hubLog().append({ type: "pairing.asked", at: new Date().toISOString() });
    return html(401, pages.pairPage(req.url));
  }
  if (req.url === "/docs/") return html(200, "<!doctype html><meta charset=utf-8><title>Paired</title><p style=\"font:15px system-ui\">This browser is paired with the hub. Open a plan or document from Coordinator.</p>");
  const p = pages.docPage(req.url);
  if (!p) return html(404, "<!doctype html><p>No such document.</p>");
  if (p.redirect) return html(301, "", { location: p.redirect });
  html(200, p.html);
}

// A document's file by its key, sandboxed by its header however it's opened. Its sandbox gives the document an
// origin of its own, so its own fetches of its files are cross-origin: any origin may read them, without credentials,
// since the key in the path is all that reading one takes.
function docFile(req, res) {
  const f = pages.docFile(req.url);
  if (!f) {
    res.writeHead(404, { "content-type": "text/plain", "cache-control": "no-store", "access-control-allow-origin": "*" });
    return res.end("No such file.");
  }
  res.writeHead(200, { "content-type": f.type, "cache-control": "no-store", "content-security-policy": pages.SANDBOX, "access-control-allow-origin": "*" });
  res.end(readFileSync(f.file));
}

// Where a plan stands, to its open page in a paired browser (pages.js planNow): at once when it isn't as the page last
// heard (`seen`, the tag of that answer), else once it changes, or the same again after 25 seconds. It waits on the
// hub's Events, so nothing asks again and again.
async function now(req, res) {
  const reply = (status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (!pages.paired(req.headers.cookie)) return reply(401, { error: "Pair this browser with the hub first." });
  const seen = new URL(req.url, "http://hub").searchParams.get("seen");
  for (const end = Date.now() + 25_000; ; ) {
    const { seq } = hubLog().state();
    const plan = pages.planNow(req.url);
    if (!plan) return reply(404, { error: "No such plan." });
    if (plan.tag !== seen || Date.now() >= end || res.destroyed) return reply(200, plan);
    await hubLog().wait(seq, end - Date.now());
  }
}

// A POST from a plan's page: a paired browser, from the hub's own page (its Origin; a document's sandboxed frame sends
// none of its own), sending JSON (at most 64KB) with the version on screen and when it was published; `run(seen, plan,
// reply)` answers it, `plan` the one its path names (pages.js planOf).
function fromPage(req, res, run) {
  const reply = (status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (!pages.paired(req.headers.cookie)) return reply(401, { error: "Pair this browser with the hub first." });
  if (req.headers.origin !== `https://${req.headers.host}`) return reply(403, { error: "Only the hub's own page can." });
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return reply(415, { error: "Send JSON." });
  let body = "";
  req.on("data", (c) => {
    if (body.length <= 65536) body += c;
  });
  req.on("end", async () => {
    if (body.length > 65536) return reply(413, { error: "That's too much to send at once: remove some of it." });
    let seen;
    try {
      seen = JSON.parse(body);
    } catch {
      return reply(400, { error: "Not JSON." });
    }
    if (!Number.isInteger(seen?.version) || typeof seen.at !== "string") return reply(400, { error: "Give the version on screen and when it was published." });
    const p = pages.planOf(req.url);
    if (!p) return reply(404, { error: "No such plan." });
    run(seen, p, reply);
  });
}

// Approve from a plan's page (fromPage): Herdr's own `plan approve` run as the user, refused (409, with where the plan
// stands) once that version was replaced or the plan approved.
const approveFromPage = (req, res, methods) =>
  fromPage(req, res, async (seen, p, reply) => {
    const r = await answer(["plan", "approve", p.plan, "--issue", p.slug, "--version", String(seen.version), "--at", seen.at, "--json"], undefined, null, methods);
    if (r.code === 0) return reply(200, { version: JSON.parse(r.stdout).approved.version });
    if (r.code === 4) return reply(409, { error: r.stderr.trim(), ...pages.standing(p.slug, p.name) });
    reply(500, { error: r.stderr.trim() || "The hub couldn't approve it." });
  });

// Request changes from a plan's page (fromPage: its `text` the user's words, about the plan's `part` and its
// `quote` or the whole; with `comment`, one of theirs still open reworded, or with `remove` taken back): Plan feedback's send
// or change run as the user, answering who it was told to; refused (409, with where the plan stands) once that version was replaced.
const feedbackFromPage = (req, res, methods) =>
  fromPage(req, res, async (seen, p, reply) => {
    const { id, repo } = pages.issueOfPlan(p.slug);
    const { version, at, text, part, quote, comment, remove } = seen;
    const input = JSON.stringify({ issue: id, document: p.name, ...(comment ? { comment, text, remove } : { version, at, text, part, quote }) });
    const r = await answer(["feature", "plan-feedback", repo, "--action", comment ? "change" : "send"], input, null, methods);
    if (r.code === 0) return reply(200, JSON.parse(r.stdout));
    if (r.code === 4) return reply(409, { error: r.stderr.trim(), ...pages.standing(p.slug, p.name) });
    reply(r.code === 2 || r.code === 3 ? 400 : 500, { error: r.stderr.trim() || "The hub couldn't send it." });
  });

// The pairing form: the code used up, the browser's cookie set, and back to the page it came from (a document's
// only); a wrong or old code is shown the form again.
function pairing(req, res) {
  let body = "";
  req.on("data", (c) => {
    body += c;
    if (body.length > 4096) req.destroy();
  });
  req.on("end", () => {
    const form = new URLSearchParams(body);
    const back = /^\/docs\/[^\s]*$/.test(form.get("back") ?? "") ? form.get("back") : "/docs/";
    const secret = pages.pair(form.get("code"));
    if (!secret) {
      res.writeHead(401, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(pages.pairPage(back, true));
    }
    res.writeHead(303, { location: back, "set-cookie": pages.cookie(secret), "cache-control": "no-store" });
    res.end();
  });
}

// The API's HTTPS servers, at the hub's Tailscale name, once its certificate is there (a promise of them), when the
// hub has a token; else null. Refused without Tailscale. The certificate is renewed each day (`renew`). `current()` says whether coord's files are still this server's code: once they're not (the mod installed new
// ones), a call is answered 503 and a server of the new code started, from a process of its own, since stopping
// this one ends everything it started.
export async function listen(log = () => {}, current = () => true, methods = () => null) {
  const k = kept();
  if (!k) return null;
  const t = tailnet();
  await certify(t);
  let restarting = false;
  const handle = (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // coord's files aren't this server's code any more: answered 503 (true) and a server of the new code started.
    const stale = () => {
      if (current()) return false;
      if (!restarting) {
        restarting = true;
        const child = spawn(process.execPath, [COORD(), "status"], { detached: true, stdio: "ignore" });
        child.on("exit", () => { restarting = false; });
        child.unref();
      }
      reply(503, { error: "restarting on new code" });
      return true;
    };
    // The user's browser: documents for a paired one, the pairing page for any other.
    if (req.method === "GET" && /^\/docs\/[^/]+\/[^/]+\/now\?/.test(req.url)) {
      if (stale()) return;
      return now(req, res);
    }
    if (req.method === "GET" && req.url.startsWith("/docs/")) return page(req, res);
    if (req.method === "GET" && req.url.startsWith("/doc-files/")) return docFile(req, res);
    if (req.method === "POST" && /^\/docs\/[^/]+\/[^/]+\/approve$/.test(req.url)) {
      if (stale()) return;
      return approveFromPage(req, res, methods());
    }
    if (req.method === "POST" && /^\/docs\/[^/]+\/[^/]+\/feedback$/.test(req.url)) {
      if (stale()) return;
      return feedbackFromPage(req, res, methods());
    }
    if (req.method === "POST" && req.url === "/pair") return pairing(req, res);
    // The hub's State for the user's mod, and the Events after a number (waiting up to 25 seconds for one): the
    // mod keeps its own copy from them. Events gone from the log answer null: load State again.
    if (req.method === "GET" && (req.url === "/state" || req.url.startsWith("/events?"))) {
      if (!allowed(req.headers.authorization)) return reply(401, { error: "not the user's token" });
      if (stale()) return;
      const m = methods();
      if (!m?.hubState) return reply(503, { error: "the hub's server isn't serving State" });
      if (req.url === "/state") return reply(200, m.hubState());
      const after = Number(new URL(req.url, "http://hub").searchParams.get("after"));
      if (!Number.isInteger(after) || after < 0) return reply(400, { error: "events?after=<a number>" });
      return Promise.resolve(m.events({ after })).then((events) => reply(200, { events }));
    }
    // The user's console: MCP over HTTP with the user's token, its one tool asking as the user (bus.js USER_TYPES).
    if (req.url === "/mcp") {
      if (req.method !== "POST") return reply(405, { error: "POST JSON-RPC to /mcp" });
      if (!allowed(req.headers.authorization)) return reply(401, { error: "not the user's token" });
      if (stale()) return;
      let body = "";
      req.on("data", (c) => {
        body += c;
        if (body.length > BODY_MAX) req.destroy();
      });
      req.on("end", async () => {
        let msg;
        try {
          msg = JSON.parse(body);
        } catch {
          return reply(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON." } });
        }
        const answered = await mcpAnswer(msg, {
          describe: USER_TOOL,
          ask: (type, body) => handleUser(type, body, (args, _env, input) => answer(args, input, null, methods())),
        });
        if (!answered) {
          res.writeHead(202);
          return res.end();
        }
        reply(200, answered);
      });
      return;
    }
    if (req.method !== "POST" || !["/coord", "/bus"].includes(req.url)) return reply(404, { error: "POST /coord or /bus" });
    // /bus: an agent, known by its own token (start.js), acting as its slot alone; /coord: the user's mod.
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    const agent = req.url === "/bus" ? slotOfToken(token) : null;
    if (req.url === "/bus" && !agent) {
      // Perhaps a slot's own agent, locked out: the hub looks for itself (readmit.js), told nothing of who asked.
      if (token) methods()?.tokenRefused?.();
      return reply(401, { error: "not an agent's token" });
    }
    if (req.url === "/coord" && !allowed(req.headers.authorization)) return reply(401, { error: "not the user's token" });
    if (stale()) return;
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > BODY_MAX) req.destroy();
    });
    req.on("end", async () => {
      let call;
      try {
        call = JSON.parse(body);
      } catch {
        return reply(400, { error: "not JSON" });
      }
      if (agent) {
        // The Port's own ask, as its agent starts: the types its tool is described with.
        if (call.type === "tool") return reply(200, { code: 0, stdout: JSON.stringify(AGENT_TOOL()), stderr: "" });
        const r = await ask(agent, call.type, call.body, (args, env, input) => answer(args, input, env.COORD_AS_SLOT, methods()));
        // The reminders due for its slot, given with this answer (never typed into its terminal).
        const due = takeDue(REMINDING, agent);
        return reply(200, due.length ? { ...r, stdout: [String(r.stdout ?? "").trim(), ...due].filter(Boolean).join("\n\n") } : r);
      }
      if (!Array.isArray(call.args) || !call.args.every((a) => typeof a === "string")) return reply(400, { error: "args is a list of strings" });
      reply(200, await answer(call.args, call.input, null, methods()));
    });
  };
  const server = createServer(credentials(), handle);
  await new Promise((done, fail) => server.once("error", fail).listen(k.port ?? PORT, t.ip, done));
  server.on("error", (e) => log(`hub API on ${t.name}:${k.port ?? PORT}: ${e.message}`));
  serving = { server, t };
  server.on("close", () => serving?.server === server && (serving = null));
  return [server];
}

// The serving API's certificate renewed (`tailscale cert` gets a new one only near expiry) and served to every
// connection after; the hub's server runs it once a day.
let serving = null;
export async function renew() {
  if (!serving) return;
  const { server, t } = serving;
  await certify(t);
  server.setSecureContext(credentials());
}
