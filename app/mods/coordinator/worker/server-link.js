// The hub's server, for coord's commands: kept running, and asked. A command the server answers itself (coord.js runHere)
// calls the server's own methods; one in a process of its own asks over its socket. Run by Node, never loaded by the mod.

import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { homeOf, live, liveVersion, ROOT } from "./install-code.js";
import { exclusive } from "./lock.js";
import { HC } from "./hc.js";
import { HUB, SOCKET, STATE } from "./issues.js";
import { fail, failed, io } from "./run.js";

const NAME = "coordinator";
// The code a call fails with when the server stopped before it answered, so whether it did what was asked isn't known.
export const CUT = 75;

function request(method, params) {
  return new Promise((resolve, reject) => {
    const conn = connect(SOCKET);
    let buffer = "";
    conn.on("error", reject);
    // Closed with no answer (the server exited, moving to a new version): said, or this process would end without a word.
    conn.on("close", () => reject(Object.assign(new Error("The hub's server stopped before it answered."), { refusal: CUT })));
    conn.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      conn.end();
      const reply = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
      if (reply.error) reject(Object.assign(new Error(reply.error.message), { refusal: reply.error.code }));
      else resolve(reply.result);
    });
    conn.write(`${JSON.stringify({ method, params })}\n`);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The hub's server kept running by a plain sh loop, with no coord code in it, so no Version can break it: it runs the
// server from `current` in coord's home ($1) with the PATH it's given ($2), and again whenever it exits. A Version
// whose server has stayed up $3 seconds (30) is `last-good`; one whose server exits three times sooner is marked bad
// (versions/<name>.bad, never installed again) and `current` goes back to `last-good`. A link is moved by one rename.
export const SERVER_LOOP = `h="$1"; export PATH="$2"; up="\${3:-30}"; fails=0; was=""
point() { node -e 'const f = require("fs"), [h, n, v] = process.argv.slice(1), t = h + "/." + n + "." + process.pid; f.rmSync(t, { force: true }); f.symlinkSync("versions/" + v, t); f.renameSync(t, h + "/" + n);' "$h" "$1" "$2"; }
while :; do
  v=$(basename "$(readlink "$h/current")" 2>/dev/null)
  if [ -z "$v" ] || [ ! -f "$h/current/worker/coord.js" ]; then sleep 5; continue; fi
  [ "$v" = "$was" ] || fails=0; was="$v"
  start=$(date +%s)
  node "$h/versions/$v/worker/coord.js" serve "$PATH" &
  pid=$!
  ( sleep "$up"; kill -0 "$pid" 2>/dev/null && point last-good "$v" ) &
  wait "$pid"
  if [ $(( $(date +%s) - start )) -lt "$up" ]; then fails=$((fails + 1)); else fails=0; fi
  if [ "$fails" -ge 3 ]; then
    : > "$h/versions/$v.bad"
    good=$(basename "$(readlink "$h/last-good")" 2>/dev/null)
    if [ -n "$good" ] && [ "$good" != "$v" ] && [ -d "$h/versions/$good" ]; then point current "$good"; fi
    fails=0
  fi
  sleep 1
done`;

// The server's PATH: hc's and node's folders, then the PATH it's started from, each folder once. A restart started from
// the server inherits the PATH this built, so without dropping repeats it would grow by both folders every time.
export function serverPath(path = process.env.PATH ?? "") {
  return [...new Set([dirname(HC), dirname(process.execPath), ...path.split(delimiter)].filter(Boolean))].join(delimiter);
}

// A server running the current Version: the one there is, else one started now in a hidden terminal of herdr-core's
// (installed, under SERVER_LOOP; run from a checkout, as it is), one restart at a time: a call that finds another
// restarting waits for its server, and one running older code is told to stop, so its loop starts the current one.
async function ready() {
  // Only the hub has a server: anywhere else, coord does its local work and nothing more.
  if (!existsSync(HUB)) throw new Error("This machine isn't the hub: Coordinator's server runs only there.");
  const want = liveVersion();
  const serving = async () => {
    for (let i = 0; i < 100; i++) {
      if ((await request("hello").catch(() => null))?.version === want) return true;
      await sleep(100);
    }
    return false;
  };
  if ((await request("hello").catch(() => null))?.version === want) return;
  mkdirSync(STATE, { recursive: true });
  await exclusive(join(STATE, "restart.lock"), {}, async () => {
    if ((await request("hello").catch(() => null))?.version === want) return;
    const path = serverPath();
    const home = homeOf(ROOT);
    // A loop already running restarts its server on the current Version once that one stops.
    if (home && (await request("stop").catch(() => null)) && (await serving())) return;
    try {
      execFileSync(HC, ["rm", NAME], { stdio: "ignore" });
    } catch {}
    const argv = home ? ["sh", "-c", SERVER_LOOP, "sh", home, path] : [process.execPath, live("worker/coord.js"), "serve", path];
    execFileSync(HC, ["run", "--bg", "--no-parent", "--no-notify", "--name", NAME, "--", ...argv], { stdio: "ignore" });
    await serving();
  }, serving);
  if ((await request("hello").catch(() => null))?.version !== want) throw new Error("The coordinator server didn't start; `hc read coordinator` shows why.");
}

export async function call(method, params) {
  const here = io().methods;
  if (here) {
    try {
      return await here[method](params);
    } catch (e) {
      return failed(e);
    }
  }
  await ready().catch((e) => fail(e.message));
  return request(method, params).catch((e) => fail(e.message, e.refusal ?? 1));
}

// A call that may go unanswered (the server can't start): null then, never an exit.
export const attempt = async (method, params) => {
  const here = io().methods;
  if (here) {
    try {
      return await here[method](params);
    } catch {
      return null;
    }
  }
  return ready().then(() => request(method, params)).catch(() => null);
};
