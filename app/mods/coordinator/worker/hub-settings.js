// The hub's own settings (its development folder, the machines switched on, the throttle, the last machine picked,
// which of the user's accounts acts for each org), in its State: changed only by Events on its log. On a machine
// that isn't the hub there are none. Run by Node on the hub, never loaded by the mod.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hubLog } from "./hub-log.js";
import { Refusal } from "./refusal.js";

const isHub = () => existsSync(join(homedir(), ".local/state/coordinator/hub"));

export const hubSettings = () => (isHub() ? hubLog().state().hub ?? {} : {});

// Some settings changed (a null takes one out), the rest kept; says them all after. Nothing is written when none differ.
// The hub's own computer given a new name (`self`) is the same computer, so it's renamed everywhere State names it.
export function setHubSettings(change) {
  if (!isHub()) throw new Refusal("This machine isn't the hub.", 6);
  for (const [name, what] of [["rest_after", "whole minutes"], ["wake_limit", "a whole number"]])
    if (change[name] != null && !(Number.isInteger(change[name]) && change[name] >= 0)) throw new Refusal(`${name} is ${what}, 0 or more (0 turns it off).`, 2);
  return hubLog().locked(() => {
    const now = hubSettings();
    const { self, ...rest } = change;
    if (self && now.self && self !== now.self) hubLog().append({ type: "machine.renamed", from: now.self, to: self });
    const after = hubSettings();
    const all = self && now.self ? rest : change;
    const differs = Object.entries(all).some(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(after[k] ?? null));
    if (differs) hubLog().append({ type: "hub.settings", change: all });
    return hubSettings();
  });
}

// The hub's development folder, ~ expanded.
export const development = () => (hubSettings().development ?? "~/Development").replace(/^~(?=$|\/)/, homedir());
