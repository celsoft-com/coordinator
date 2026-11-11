// What the panel does to a slot: resume its agent, or remove it through
// Herdr's own Remove worktree dialog (closes the space, deletes the checkout,
// keeps the branch).

import { run, openOverlay } from "herdr";
import { brief } from "./shared.js";
import { agentArgv, installCoord } from "./install.js";

export async function resume(space, slot) {
  await installCoord(space.machine);
  run("tab.new", { space: space.id, folder: space.folder, argv: agentArgv(brief(slot.repo, slot.track), true) });
}

export function remove(space) {
  openOverlay({ mod: "worktree", kind: "dialog", width: 520, props: { space: space.id, action: "remove" } });
}
