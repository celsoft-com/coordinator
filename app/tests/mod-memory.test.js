// The mod's memory across reloads, as Herdr runs it: every copy of every mod of a window shares one script engine,
// which frees a reloaded mod's modules only with the whole engine (herdr-app src/window.rs, `files_changed`), so
// whatever an old load's modules still hold stays until Herdr starts a fresh one. Node's module map never frees an
// imported module either, so a process importing the mod again and again, as Mod sync's reloads do, keeps what
// Herdr's engine keeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOD, scratch } from "./helpers.js";

// Herdr's ceiling for a window's mods (herdr-shell's sandbox.rs memory_limit_bytes), and the share at which a reload
// starts a fresh engine (window.rs RESTART_MODS_AT).
const CEILING = 256 * 1024 * 1024;
const RESTART_AT = 0.75;

// One process loading the mod `gens` times, each load a copy of the mod's folder of its own (every module evaluated
// afresh, as a reload is): drawn in the panel, following the hub's State, the hub's log started afresh once (State
// loaded whole), then handed to the next load as Mod sync does just before it copies new files in. With `state`
// false the loads follow nothing: what the code alone costs. Answers the heap after each load, collected.
const GENERATIONS = `
import { cpSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { fakeCx } from "gpui-kit";
const [mod, home, gens, withState] = [process.env.MOD, process.env.SCRATCH, Number(process.env.GENS), process.env.WITH_STATE === "1"];
fake.appHome = home;
fake.shared["coordinator.settings"] = { seen: { machine: "mini", online: true } };
// The hub's State, about the size of the user's (its JSON 3.7 MB): JSON text the request parses, as a fetch does.
const { empty } = await import(join(mod, "shared/state.js"));
const state = empty();
state.seq = 1000;
for (let i = 0; i < 20000; i++) state.messages.push({ id: "m" + i, from: "user", to: "coordinator@s" + (i % 40), text: "a message long enough to be like the user's own, about the work at hand, number " + i, at: "2026-12-21T13:33:17.000Z", read: null });
for (let i = 0; i < 40; i++) state.slots["coordinator@s" + i] = { machine: "mini", branch: "s" + i, properties: [], badges: [] };
const json = JSON.stringify({ seq: state.seq, state });
const heaps = [];
for (let g = 0; g < gens; g++) {
  const dir = join(home, "gen-" + g);
  cpSync(mod, dir, { recursive: true });
  const { default: Coordinator } = await import(join(dir, "main.js"));
  const hs = await import(join(dir, "hub-state.js"));
  // The panel drawn, following State: its cx's work is never run here, so nothing reaches for a hub.
  const cx = fakeCx();
  cx.spawn = () => {};
  fake.props = {};
  const view = new Coordinator();
  view.init({}, cx);
  if (withState) {
    let reset = false;
    const get = async (path) => {
      if (path === "/state") return JSON.parse(json);
      if (!reset) return ((reset = true), { events: null });
      return { events: [] };
    };
    for (let i = 0; i < 3; i++) await hs.followHub(() => {}, { get });
    if (hs.hubStatus().behind || !hs.hubState()) throw new Error("load " + g + " didn't follow the hub's State");
    view.render(cx);
    // The group dialog's icon picker opened: Lucide's whole library decoded.
    (await import(join(dir, "shared/icons.js"))).iconNames();
  }
  // Mod sync's hand-over, just before the next load's files land.
  hs.keepState();
  global.gc();
  global.gc();
  heaps.push(process.memoryUsage().heapUsed);
}
console.log(JSON.stringify({ heaps, json: json.length }));
`;

function generations(t, { gens, state }) {
  const home = scratch(t);
  const script = join(home, "generations.mjs");
  writeFileSync(script, GENERATIONS);
  const out = execFileSync("node", ["--expose-gc", "--import", join(MOD, "../../tests/fakes/register.js"), script], {
    encoding: "utf8",
    env: { ...process.env, MOD, SCRATCH: home, GENS: String(gens), WITH_STATE: state ? "1" : "0" },
    maxBuffer: 1 << 24,
  });
  return JSON.parse(out.trim().split("\n").at(-1));
}

// What each load after the first few keeps, on average.
const perLoad = ({ heaps }) => (heaps.at(-1) - heaps[2]) / (heaps.length - 3);
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

test("a reload of the mod keeps none of its State: what each load leaves behind is its code alone, however big the hub's State and however often its log starts afresh", (t) => {
  const code = generations(t, { gens: 6, state: false });
  const followed = generations(t, { gens: 6, state: true });
  const kept = perLoad(followed) - perLoad(code);
  const reloads = Math.floor((CEILING * RESTART_AT) / Math.max(perLoad(followed), 1));
  t.diagnostic(`each load's code: ${mb(perLoad(code))}; each load following State (its JSON ${mb(followed.json)}): ${mb(perLoad(followed))}; ${reloads} reloads before Herdr's ${mb(CEILING)} engine reaches ${RESTART_AT * 100}% (measured in Node: QuickJS's sizes differ, what's kept doesn't)`);
  assert.ok(kept < followed.json / 4, `each load leaves ${mb(kept)} beyond its code behind, with the hub's State ${mb(followed.json)} of JSON: an old load still holds State`);
});
