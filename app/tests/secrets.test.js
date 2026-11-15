// A checkout's .env.secrets: names and states out, values only in; refused unless git ignores it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, json, sh, node } from "./helpers.js";

test("secrets: names and states, never values; set and added only where git ignores the file; a new worktree starts with a copy", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  writeFileSync(join(checkout, "secrets.tmpl"), "API_KEY=\nDB_URL=\n");
  writeFileSync(join(checkout, ".env.secrets"), "API_KEY=abc123\nOTHER=\n");
  assert.match(coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ DB_URL: "x" })).err, /git doesn't ignore \.env\.secrets/);
  writeFileSync(join(checkout, ".gitignore"), ".env.secrets\n");
  sh(home, "git add .gitignore secrets.tmpl && git commit -q -m ignore && git push -q", checkout);
  let v = json(home, ["secrets", "demo"]);
  assert.equal(v.ignored, true);
  assert.deepEqual(v.keys, [{ name: "API_KEY", declared: true, state: "filled" }, { name: "DB_URL", declared: true, state: "missing" }, { name: "OTHER", declared: false, state: "empty" }]);
  assert.ok(!JSON.stringify(v).includes("abc123"));
  v = JSON.parse(coord(home, ["secrets", "set", "demo", "--json"], home, JSON.stringify({ DB_URL: "postgres://u:p w@h/db", API_KEY: "new" })).out);
  assert.deepEqual(v.keys.map((k) => k.state), ["filled", "filled", "empty"]);
  assert.equal(readFileSync(join(checkout, ".env.secrets"), "utf8"), "API_KEY=new\nOTHER=\nDB_URL='postgres://u:p w@h/db'\n");
  assert.equal(statSync(join(checkout, ".env.secrets")).mode & 0o777, 0o600);
  assert.equal(sh(home, ". ./.env.secrets && printf %s \"$DB_URL\"", checkout), "postgres://u:p w@h/db");

  const wt = startSlot(home, "demo", "t1");
  node(home, `const { seed } = await import(mod + "/worker/secrets.js"); seed(${JSON.stringify(wt)}, ${JSON.stringify(checkout)});`);
  assert.equal(readFileSync(join(wt, ".env.secrets"), "utf8"), readFileSync(join(checkout, ".env.secrets"), "utf8"));
  const added = coord(home, ["secrets", "add", "STRIPE_KEY"], wt);
  assert.match(added.out, /Added STRIPE_KEY/);
  assert.match(readFileSync(join(checkout, ".env.secrets"), "utf8"), /\nSTRIPE_KEY=\n$/);
  assert.match(readFileSync(join(wt, ".env.secrets"), "utf8"), /\nSTRIPE_KEY=\n$/);
  assert.match(coord(home, ["secrets", "add", "STRIPE_KEY"], wt).out, /there already/);
  assert.equal(json(home, ["secrets", "demo@t1"]).keys.find((k) => k.name === "STRIPE_KEY").state, "empty");
  // A slot's values are set in its worktree, on its machine, from input.
  coord(home, ["secrets", "set", "demo@t1"], home, JSON.stringify({ STRIPE_KEY: "sk" }));
  assert.match(readFileSync(join(wt, ".env.secrets"), "utf8"), /\nSTRIPE_KEY=sk\n$/);
  assert.match(coord(home, ["secrets", "add", "bad-name"], wt).err, /isn't a name a shell takes/);
});
