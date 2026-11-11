// Shared by the mod and by coord on each machine: what a slot is, where coord
// lives, and what an agent is told at start. No imports, so both can load it.

// Where coord is installed on each machine, under its home.
export const COORD_HOME = ".local/share/coordinator";

export const slotName = (repo, track) => `${repo}@${track}`;

// A track is a branch name Herdr's worktree folder keeps as it is.
export const TRACK = /^[A-Za-z0-9._-]+$/;

// "repo@track", or null.
export function parseSlot(text) {
  const m = (text ?? "").match(/^([^/@\s]+)@([A-Za-z0-9._-]+)$/);
  return m ? { repo: m[1], track: m[2] } : null;
}

// The slot whose worktree a folder is, where Herdr makes worktrees: ~/.herdr/worktrees/<repo>/<track>; or null.
export function slotOf(path) {
  const m = (path ?? "").match(/\/\.herdr\/worktrees\/([^/]+)\/([^/]+)\/?$/);
  return m ? { repo: m[1], track: m[2] } : null;
}

export const brief = (repo, track) => `You are the agent for ${repo} on track ${track}, in its worktree on branch ${track}. Your slot is ${slotName(repo, track)}.
Other agents each drive a slot, <repo>@<track>: one repo's worktree on one track, ~/.herdr/worktrees/<repo>/<track>.
\`coord ls\` lists the agents on this machine by slot, with their status.
\`coord send <slot> "<message>"\` delivers a message to that slot's agent, signed with your slot.
Your track may be an issue's: \`coord issue\` shows it (its title, repos, and what it's about), \`coord issue ls\` lists the open ones, and \`coord issue edit\` changes one; issues live on the hub, not in any repo, so never copy their text into commits or PRs.
Messages from other agents arrive as "From <slot> (<address>): ..."; answer with coord send to that slot. \`coord log\` shows the messages sent on this machine.
When your work is done and committed, \`coord land\` lands it: it checks the branch is clean and on top of the default branch (rebase if it says so), then pushes it or opens its PR, as the repo's .coordinator/settings.json says. You get a message here when a PR merges or closes; never push to the default branch yourself.`;
