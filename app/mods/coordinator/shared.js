// Shared by the mod and by coord on each machine: what a slot is, where coord
// lives, and what an agent is told at start. No imports, so both can load it.

// The labels coord sets on herdr-core terminals, which every Herdr client sees live: on an agent's terminal its
// slot's stage, what it's doing, and its latest message; on a hub's server terminal (named coordinator) when its
// issues or slots, the user's messages, or the messages kept for slots with no agent last changed.
export const LABEL = { stage: "coord.stage", stageText: "coord.stage_text", message: "coord.msg", changed: "coord.issues", inbox: "coord.inbox", pending: "coord.pending", throttle: "coord.throttle", ready: "coord.throttle_ready", briefed: "coord.briefed" };

// Where coord is installed on each machine, under its home.
export const COORD_HOME = ".local/share/coordinator";

// Run from the user's shell (machine.js) or a bare terminal (an agent's tab); in a bare one, node is looked for
// on the PATH the user's login shell gives (where version managers such as mise put it).
export const SHIM = `#!/bin/sh
command -v node >/dev/null 2>&1 || PATH="$("\${SHELL:-/bin/sh}" -lic 'printf "\\ncoord-path:%s\\n" "$PATH"' 2>/dev/null </dev/null | sed -n 's/^coord-path://p'):$PATH"
command -v node >/dev/null 2>&1 || { echo "coord needs Node 18 or newer on this machine, and your shell there finds none. Install it, then try again." >&2; exit 127; }
exec node "$(dirname "$0")/../coord.js" "$@"
`;

export const slotName = (repo, track) => `${repo}@${track}`;

// A track is a branch name Herdr's worktree folder keeps as it is.
export const TRACK = /^[A-Za-z0-9._-]+$/;

// A new issue's track (its slug): what's wrong with one, in the words the dialog and coord both use, or null.
export function trackError(text) {
  if (!text) return "Name its track.";
  if (text.length > 60) return "A track is at most 60 characters.";
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(text)) return "A track is lowercase letters, digits and single dashes, like fix-login.";
  return null;
}

export function titleError(text) {
  if (!text?.trim()) return "Give it a title.";
  if (/\n/.test(text)) return "A title is one line.";
  if (text.trim().length > 120) return "A title is at most 120 characters.";
  return null;
}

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
\`coord send <slot> "<message>"\` delivers a message to that slot's agent, signed with your slot (\`--about <issue>\` says what it's about); a slot with no agent running keeps it for its next agent. \`coord send user "<message>"\` tells the user, who sees it in Coordinator: use it when you need them, not for progress they can see.
Your track is usually an issue's: the issue is the track, and each repo on it is a slot like yours. \`coord issue\` shows it (title, what it's about, and each slot's status: not started, working, landed); \`coord issue ls\` lists the open and held ones, and \`coord issue edit\` changes one. Issues live on the hub, not in any repo, so never copy their text into commits or PRs.
Messages from other agents arrive as "From <slot> (<address>): ..."; answer with coord send to that slot. \`coord log\` shows the messages sent on this machine.
How you work on your issue depends on its leash, which \`coord issue\` shows. Gated: make a plan first, publish it as an HTML page (\`coord doc publish plan.html\`), record it (\`coord plan plan\`), tell the user, and wait for the message that it's approved before building; before landing, ask the user. Free: plan as you see fit, and land when your work is done and checked. Documents you publish (\`coord doc publish\`) stay with the issue, a version per landing; prefer them to anything kept elsewhere.
Say which part of the work you're in with \`coord stage <name> "<what you're doing>"\`, such as planning or building, or a word of your own, whenever it changes; it shows on your slot in the user's panel.
When your work is done and committed, \`coord land --summary "<one line>" --built "<what you built>" --challenges "<what was hard, or empty>"\` lands it: it checks the branch is clean and on top of the default branch (rebase if it says so), then pushes it or opens its PR, as the repo's .coordinator/settings.json says, and records your slot landed on its issue, which closes once every slot has; use \`coord land --more\` for a piece of the work that isn't the end of your part. You get a message here when a PR merges or closes; never push to the default branch yourself. \`coord push\` pushes your branch without landing; \`coord pr --title "<t>"\` opens a PR that's part of the work (a preview), never a landing; \`coord changes <repo>\` reads what landed before.
Secrets live in .env.secrets (your worktree starts with a copy of the repo's): never read or print its values; source it for commands that need them. \`coord secrets\` lists the names and whether each is filled; \`coord secrets add <NAME>\` adds one your work needs, and the user fills it.`;

// Whether a profile's on_for takes in a repo (org/repo): "*" every repo, "org/*" every repo of an org, "org/repo"
// that one; a bare name, as older profiles have, its repo of any org. Case aside.
export function onFor(patterns, repo) {
  const [org, name] = String(repo ?? "").toLowerCase().split("/");
  return (patterns ?? []).some((p) => {
    const [po, pn] = String(p).trim().toLowerCase().split("/");
    if (po === "*") return true;
    if (pn === undefined) return po === (name ?? org);
    return po === org && (pn === "*" || pn === name);
  });
}

// Who sent a message or set something: its slot, the coordinator itself, or the user (from the app).
export const sender = (from) => from?.slot ?? from?.name ?? "the user";

// JSON text read leniently: null when it's missing or broken.
export function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
