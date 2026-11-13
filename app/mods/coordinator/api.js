// The hub's API: what the user's mod calls, over HTTP on the tailnet (which encrypts it), with the user's token.
// The hub keeps only the token's hash (hub/api.json); `coord hub token` makes a new one, printed once for the mod
// that asked, and the one before stops working. A call runs one coord command here, as the user, and answers its
// output and exit code. Run by Node, never loaded by the mod.

import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";
import { slotOfToken } from "./start.js";
import { catalog, handle as ask } from "./bus.js";

const FILE = () => join(HUB, "api.json");
export const PORT = 7787;
const COORD = join(dirname(fileURLToPath(import.meta.url)), "coord.js");
const BODY_MAX = 4 * 1024 * 1024;

const sha = (text) => createHash("sha256").update(text).digest();
const kept = () => {
  try {
    return JSON.parse(readFileSync(FILE(), "utf8"));
  } catch {
    return null;
  }
};

// The address the mod reaches the hub at: its tailnet address, else this machine alone.
export function address() {
  if (process.env.COORD_API_HOST) return process.env.COORD_API_HOST;
  for (const bin of ["tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    try {
      const ip = execFileSync(bin, ["ip", "-4"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n")[0];
      if (ip) return ip;
    } catch {}
  }
  return "127.0.0.1";
}

// How an agent reaches the hub's API ({ url }), or null while the hub has none.
export function reach() {
  const k = kept();
  return k ? { url: `http://${address()}:${k.port ?? PORT}` } : null;
}

// A new token for the user's mod: { url, token }, the token printed only now. The one before stops working.
export function newToken() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't the hub.", 6);
  const token = randomBytes(32).toString("hex");
  const port = kept()?.port ?? Number(process.env.COORD_API_PORT || PORT);
  mkdirSync(HUB, { recursive: true });
  writeFileSync(FILE(), `${JSON.stringify({ port, token_sha256: sha(token).toString("hex") }, null, 2)}\n`, { mode: 0o600 });
  return { url: `http://${address()}:${port}`, token };
}

// Whether a request carries the user's token.
export function allowed(header) {
  const want = kept()?.token_sha256;
  const got = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  if (!want || !got) return false;
  return timingSafeEqual(Buffer.from(want, "hex"), sha(got));
}

// One coord command run here for the API: { code, stdout, stderr }.
export function runCoord(args, input, env = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [COORD, ...args], { env: { ...process.env, COORD_AS_SLOT: "", ...env }, maxBuffer: 16 * 1024 * 1024, timeout: 600_000 }, (e, stdout, stderr) =>
      resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

// The API's HTTP server, on the hub's tailnet address and this machine, when the hub has a token; else null.
// `current()` says whether coord's files are still this server's code: once they're not (the mod installed new
// ones), a call is answered 503 and a server of the new code started, from a process of its own, since stopping
// this one ends everything it started.
export function listen(log = () => {}, current = () => true) {
  const k = kept();
  if (!k) return null;
  let restarting = false;
  const handle = (req, res) => {
    const answer = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || !["/coord", "/bus"].includes(req.url)) return answer(404, { error: "POST /coord or /bus" });
    // /bus: an agent, known by its own token (start.js), acting as its slot alone; /coord: the user's mod.
    const agent = req.url === "/bus" ? slotOfToken(/^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1]) : null;
    if (req.url === "/bus" && !agent) return answer(401, { error: "not an agent's token" });
    if (req.url === "/coord" && !allowed(req.headers.authorization)) return answer(401, { error: "not the user's token" });
    if (!current()) {
      if (!restarting) {
        restarting = true;
        const child = spawn(process.execPath, [COORD, "status"], { detached: true, stdio: "ignore" });
        child.on("exit", () => { restarting = false; });
        child.unref();
      }
      return answer(503, { error: "restarting on new code" });
    }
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
        return answer(400, { error: "not JSON" });
      }
      if (agent) {
        if (call.type === "catalog") return answer(200, { code: 0, stdout: JSON.stringify(catalog()), stderr: "" });
        return answer(200, await ask(agent, call.type, call.body, (args, env) => runCoord(args, undefined, env)));
      }
      if (!Array.isArray(call.args) || !call.args.every((a) => typeof a === "string")) return answer(400, { error: "args is a list of strings" });
      answer(200, await runCoord(call.args, call.input));
    });
  };
  const servers = [...new Set([address(), "127.0.0.1"])].map((host) =>
    createServer(handle).on("error", (e) => log(`hub API on ${host}:${k.port}: ${e.message}`)).listen(k.port, host));
  return servers;
}
