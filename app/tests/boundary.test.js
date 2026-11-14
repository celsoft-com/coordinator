// The mod only asks the hub and draws: the hub alone does machine work and changes State. Held here: no mod file runs
// anything on a machine, or opens or closes an agent's space, but those named, each for a reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";
import { COORD_FILES } from "../mods/coordinator/shared.js";

// The mod files that may reach a machine themselves, each for a reason.
const ALLOWED = {
  "machine.js": "runs the others' commands through Herdr, with the user's PATH",
  "bootstrap.js": "what no hub can do yet: setting one up, its server started and token taken, a new machine given its key",
  "console.js": "the user's own console, on their own computer",
  "zed.js": "opening Zed, on the user's own computer",
  "sync.js": "Mod sync, the mod's own code",
};

// coord's files, run by Node on the hub and machines (shared.js lists them), never loaded by the mod.
const hubSide = () => new Set(COORD_FILES);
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
