// The hub's server under its loop (coord.js SERVER_LOOP): restarted whenever it stops, from the current Version, and a
// Version whose server can't stay up marked bad and rolled back from, with nobody calling a repair.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers.js";
import { SERVER_LOOP } from "../mods/coordinator/worker/coord.js";

// A Version whose `coord serve` logs its start, then stays up (`stays`) or exits at once.
function version(home, name, stays) {
  const dir = join(home, "versions", name, "worker");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "coord.js"), `require("fs").appendFileSync(${JSON.stringify(join(home, "starts.log"))}, ${JSON.stringify(name)} + " " + process.pid + "\\n");
${stays ? "setInterval(() => {}, 1000);" : "process.exit(1);"}`);
}
const starts = (home) => (existsSync(join(home, "starts.log")) ? readFileSync(join(home, "starts.log"), "utf8").trim().split("\n").filter(Boolean) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (check()) return true;
  return false;
}

// The loop started on a coord home with a short "stayed up" time; ended with everything it started.
function loop(t, home) {
  const child = spawn("sh", ["-c", SERVER_LOOP, "sh", home, process.env.PATH, "1"], { detached: true, stdio: "ignore" });
  t.after(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
    for (const line of starts(home)) {
      try {
        process.kill(Number(line.split(" ")[1]), "SIGKILL");
      } catch {}
    }
  });
  return child;
}

test("a server that stops is started again from the current Version, which is then the last good one", async (t) => {
  const home = scratch(t);
  version(home, "1-good", true);
  symlinkSync("versions/1-good", join(home, "current"));
  loop(t, home);
  assert.ok(await until(() => starts(home).length === 1), "started");
  assert.ok(await until(() => existsSync(join(home, "last-good")) && readlinkSync(join(home, "last-good")) === "versions/1-good"), "last good once it stayed up");
  process.kill(Number(starts(home)[0].split(" ")[1]), "SIGKILL");
  assert.ok(await until(() => starts(home).length === 2), "started again after it was killed");
  assert.ok(starts(home).every((l) => l.startsWith("1-good ")));
});

test("a Version whose server can't stay up is marked bad, and the loop goes back to the last good one", async (t) => {
  const home = scratch(t);
  version(home, "1-good", true);
  version(home, "2-bad", false);
  symlinkSync("versions/1-good", join(home, "last-good"));
  symlinkSync("versions/2-bad", join(home, "current"));
  loop(t, home);
  assert.ok(await until(() => readlinkSync(join(home, "current")) === "versions/1-good"), "current back on the last good Version");
  assert.ok(existsSync(join(home, "versions/2-bad.bad")), "the bad one marked, so it's never installed again");
  assert.deepEqual(starts(home).map((l) => l.split(" ")[0]).slice(0, 3), ["2-bad", "2-bad", "2-bad"]);
  assert.ok(await until(() => starts(home).some((l) => l.startsWith("1-good "))), "the good one serving");
});
