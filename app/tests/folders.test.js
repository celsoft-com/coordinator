// Where coord keeps its things (worker/folders.js): worked out when asked, never as a module loads, so whatever home a
// process has by then is the one used, by every module of the hub's and a machine's code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, node, MOD } from "./helpers.js";

const FILES = ["worker", "hub"].flatMap((d) => readdirSync(join(MOD, d)).filter((f) => f.endsWith(".js")).map((f) => `${d}/${f}`));

test("every module of worker/ and hub/ loaded in one home works in another once the process has it", (t) => {
  const first = scratch(t);
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(join(home, ".local/bin/hc"), "#!/bin/sh\necho \"second hc $*\"\n", { mode: 0o755 });
  // Those that run something as they load are loaded by what runs them, never on their own.
  const run = ["worker/coord.js", "worker/install-code.js", "worker/port.js", "hub/hub-run.js"];
  const r = node(first, `
    for (const f of ${JSON.stringify(FILES.filter((f) => !run.includes(f)))}) await import(mod + "/" + f);
    process.env.HOME = ${JSON.stringify(home)}; process.env.PATH = "/usr/bin:/bin";
    const load = (f) => import(mod + "/worker/" + f + ".js");
    const issues = await load("issues"), groups = await load("groups"), secrets = await load("secrets-store");
    issues.create({ slug: "it", title: "It", repos: ["demo"] });
    groups.create({ name: "Team" });
    secrets.add("demo", "API_KEY");
    (await load("errors")).logError(new Error("logged"), "test");
    const { here } = await load("steps");
    console.log(JSON.stringify({
      issue: issues.show("demo#it").title, group: groups.idOf("Team"), secrets: secrets.view("demo"), errors: here.errors().map((l) => [l.place, l.message]),
      docs: here.writeTree({ rel: "demo/it/plan/v1", files: [] }).folder, hc: (await load("hc")).hc("ls").trim(),
    }));`);
  assert.equal(r.issue, "It");
  assert.equal(r.docs, join(home, ".local/state/coordinator/docs/demo/it/plan/v1"));
  assert.equal(r.group, "team");
  assert.ok(JSON.stringify(r.secrets).includes("API_KEY"));
  assert.deepEqual(r.errors, [["hub", "logged"]]);
  assert.equal(r.hc, "second hc ls");
  assert.ok(!existsSync(join(first, ".local/state/coordinator")), "nothing kept in the home the modules were loaded in");
});

test("coord's state folder is written out in worker/folders.js alone", () => {
  // install-code.js runs from the copy being installed, and takes away what older versions left.
  const said = FILES.filter((f) => /homedir\(\), "\.local\/state\/coordinator/.test(readFileSync(join(MOD, f), "utf8")));
  assert.deepEqual(said, ["worker/install-code.js"]);
});
