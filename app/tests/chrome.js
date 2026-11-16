// Real Google Chrome, headless, for what only a browser decides (origins, sandboxes, frames): driven over the
// DevTools protocol with Node's own WebSocket, in a scratch profile. Chrome writes a crash dump into the user's
// own Crashpad folder as a headless browser shuts down; the dumps naming this profile are swept up after.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const BINARIES = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
export const chromePath = () => BINARIES.find((b) => existsSync(b)) ?? null;

const CRASHPAD = [join(homedir(), "Library/Application Support/Google/Chrome/Crashpad"), join(homedir(), ".config/google-chrome/Crash Reports")];
function sweep(since, profile) {
  for (const crashpad of CRASHPAD)
    for (const folder of ["new", "pending", "completed"].map((n) => join(crashpad, n)).filter((p) => existsSync(p)))
      for (const name of readdirSync(folder).filter((n) => n.endsWith(".dmp"))) {
        const dump = join(folder, name);
        if (statSync(dump).mtimeMs < since || !readFileSync(dump).includes(Buffer.from(profile))) continue;
        rmSync(dump, { force: true });
        rmSync(join(crashpad, "attachments", name.slice(0, -4)), { recursive: true, force: true });
      }
}

// A headless Chrome with one page: { send(method, params), evaluate(expression), until(expression), close() }.
// `spki`: the base64 SHA-256 of a certificate's public key it trusts, as the hub's would be by a public authority.
export async function chrome({ spki } = {}) {
  const since = Date.now();
  const profile = mkdtempSync(join(tmpdir(), "coord-chrome-"));
  const proc = spawn(chromePath(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []), "about:blank"], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !existsSync(portFile); i++) await new Promise((d) => setTimeout(d, 50));
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => ((ws.onopen = done), (ws.onerror = fail)));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.fail(new Error(msg.error.message));
    else w.done(msg.result);
  };
  const send = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++id, { done, fail });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  // The expression's value once it's truthy, or its last value after the time given.
  const until = async (expression, ms = 5000) => {
    let value;
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((d) => setTimeout(d, 50))) if ((value = await evaluate(expression))) return value;
    return value;
  };
  const close = async () => {
    ws.close();
    if (proc.exitCode === null) {
      proc.kill();
      await new Promise((d) => proc.once("exit", d));
    }
    await new Promise((d) => setTimeout(d, 500));
    sweep(since, profile);
    rmSync(profile, { recursive: true, force: true });
  };
  return { send, evaluate, until, close };
}
