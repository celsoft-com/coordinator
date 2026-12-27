// What tests of landings share: Landings run in a process of its own on a scratch machine, and a stand-in gh.
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOD, env, sh } from "./helpers.js";

// Runs code with Landings (and its history) on a machine with this home, a stand-in gh on PATH when given.
export const withLandings = (home, code, bin) =>
  JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings, pushSlot, workPr } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const { changes } = await import(${JSON.stringify(MOD + "/hub/changes.js")});
    const history = changes(process.env.HOME + "/state");
    const store = { landings: {}, stuck: {}, save() {} };
    const told = [];
    const rescued = [];
    const l = new Landings(store, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null, history, rescue: (key) => rescued.push(key) });
    ${code}`], { env: { ...env(home), PATH: `${bin ? bin + ":" : ""}${env(home).PATH}` }, encoding: "utf8" }).trim().split("\n").pop());

// A stand-in gh in a folder of its own, for PATH: every call logged in gh.log, a PR created or viewed answered.
export function gh(home, json) {
  const bin = join(home, "gh-bin");
  sh(home, `mkdir -p "${bin}"`);
  writeFileSync(join(home, "pr.json"), JSON.stringify(json));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> "${home}/gh.log"\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/5 ;; "pr view https://"*) cat "${home}/pr.json" ;; *) exit 1 ;; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}
