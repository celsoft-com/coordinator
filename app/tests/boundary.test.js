// The mod only asks the hub and draws: the hub alone does machine work and changes State. Held here: no mod file runs
// anything on a machine, or opens or closes an agent's space, but those named, each for a reason; and the hub takes
// the mod's code through its API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOD, scratch, node } from "./helpers.js";

// The mod files that may reach a machine themselves, each for a reason.
const ALLOWED = {
  "machine.js": "runs the others' commands through Herdr, with the user's PATH",
  "bootstrap.js": "what no hub can do yet: setting one up, its server started and token taken, a new machine given its key",
  "console.js": "the user's own console, on their own computer",
  "zed.js": "opening Zed, on the user's own computer",
  "sync.js": "Mod sync, the mod's own code",
};

// coord's files, run by Node on the hub and machines (bootstrap.js lists them), never loaded by the mod.
const hubSide = () => new Set([...readFileSync(join(MOD, "bootstrap.js"), "utf8").matchAll(/"([a-z0-9-]+\.js)"/g)].map((m) => m[1]));
const modFiles = () => readdirSync(MOD).filter((f) => f.endsWith(".js") && !hubSide().has(f));

test("only the files named here reach a machine themselves: no other mod file takes Herdr's exec or hc, or the shell", () => {
  assert.ok(modFiles().includes("slots.js") && !modFiles().includes("work.js"), "the mod's files, not coord's");
  for (const f of modFiles()) {
    if (f in ALLOWED) continue;
    const src = readFileSync(join(MOD, f), "utf8");
    for (const [, names] of src.matchAll(/import \{([^}]*)\} from "herdr";/g))
      for (const name of names.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]))
        assert.ok(!["exec", "hc"].includes(name), `${f} takes ${name} from herdr: machine work is the hub's (ask it through install.js), unless named in ALLOWED`);
    for (const [, names] of src.matchAll(/import \{([^}]*)\} from "\.\/machine\.js";/g))
      for (const name of names.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]))
        assert.ok(!["sh", "userShell"].includes(name), `${f} takes ${name} from machine.js: machine work is the hub's, unless named in ALLOWED`);
  }
});

test("no mod file opens or closes an agent's space but the console's own: a plain shell space for the user is all the rest open", () => {
  for (const f of modFiles()) {
    const src = readFileSync(join(MOD, f), "utf8");
    for (const [call, name, args] of src.matchAll(/run\("(space\.new|space\.close|tab\.new|tab\.close)",\s*(\{[^}]*\})/g)) {
      if (f === "console.js") continue;
      assert.ok(name === "space.new" && !/\b(argv|task)\b/.test(args), `${f}: ${call}…: the hub opens and closes agents' spaces (work.js), the mod never`);
    }
  }
});

test("the hub takes the mod's code through its API: only coord's own files, only those that differ written, marked installing meanwhile", (t) => {
  // A copy of coord, as the hub has it at ~/.local/share/coordinator, so the test never writes the checkout's files.
  const home = scratch(t);
  const copy = join(home, "coord");
  execFileSync("cp", ["-R", MOD, copy]);
  const run = (sent) => node(home, `const { writeOwn } = await import(${JSON.stringify(join(copy, "machines.js"))});
    try { console.log(JSON.stringify(writeOwn(${JSON.stringify(sent)}))); } catch (e) { console.log(JSON.stringify({ refused: e.message })); }`);
  const same = readFileSync(join(copy, "work.js"), "utf8");
  assert.deepEqual(run([{ path: "work.js", text: same }]), { changed: [] }, "the same: nothing written");
  assert.deepEqual(run([{ path: "work.js", text: same }, { path: "notes.json", text: "{}\n" }]), { changed: ["notes.json"] });
  assert.equal(readFileSync(join(copy, "notes.json"), "utf8"), "{}\n");
  assert.ok(!readdirSync(copy).includes(".installing"), "unmarked after");
  assert.match(run([{ path: "../escape.js", text: "x" }]).refused, /isn't one of coord's files/);
  assert.match(run([{ path: "sub/x.js", text: "x" }]).refused, /isn't one of coord's files/);
});
