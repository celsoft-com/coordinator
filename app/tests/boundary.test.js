// The mod only asks the hub and draws: the hub alone does machine work and changes State. Held here: no mod file runs
// anything on a machine, or opens or closes an agent's space, but those named, each for a reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";

// The mod files that may reach a machine themselves, each for a reason.
const ALLOWED = {
  "machine.js": "runs the others' commands through Herdr, with the user's PATH",
  "bootstrap.js": "what no hub can do yet: setting one up, its server started and token taken, a new machine given its key",
  "console.js": "the user's own console, on their own computer",
  "zed.js": "opening Zed, on the user's own computer",
  "clipboard.js": "the clipboard's image, on the user's own computer, which Herdr gives a mod no way to read",
  "sync.js": "Mod sync, the mod's own code",
};

// The mod's own files: those beside coord's folders (shared/, worker/, hub/).
const modFiles = () => readdirSync(MOD).filter((f) => f.endsWith(".js"));

test("only the files named here reach a machine themselves: no other mod file takes Herdr's exec or hc, or the shell", () => {
  assert.ok(modFiles().includes("slots.js") && !modFiles().includes("coord.js"), "the mod's files, not coord's");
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

test("the mod loads only coord's shared/: worker/ and hub/ run under Node on the hub and machines, never in the app", () => {
  for (const f of modFiles())
    for (const [, path] of readFileSync(join(MOD, f), "utf8").matchAll(/(?:from|import\()\s*"\.\/(worker|hub)\//g))
      assert.fail(`${f} imports from ${path}/: the mod takes only shared/ of coord's code`);
});

test("the mod has one hub: no mod file reads a list of hubs, only hub()", () => {
  for (const f of modFiles()) {
    const src = readFileSync(join(MOD, f), "utf8");
    assert.ok(!/\bhubs\(\)|\.hubs\b|\bhubs:/.test(src), `${f} reads a list of hubs: the mod has one, hub() in store.js`);
  }
});
