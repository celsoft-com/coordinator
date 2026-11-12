// Repos on a hub: those in its development folder (repos/<org>/<repo>), cloned there as they're needed,
// and repo names from what people type.

import { sh } from "./machine.js";
import { installCoord, coord } from "./install.js";

const EXPAND = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac`;

// The repos folder's path, then each repo in it as org/repo.
const REPOS = `${EXPAND}
echo "$d/repos"
cd "$d/repos" 2>/dev/null || exit 0
for r in */*/; do [ -e "$r.git" ] && echo "\${r%/}"; done`;

// { base, repos: ["org/repo", ...] } on a machine, from its development folder's repos/ (none yet: empty).
export async function listRepos(machine, development) {
  const r = await sh(machine, REPOS, [development]);
  if (r.code !== 0) throw new Error(`couldn't list repos in ${development}: ${r.stderr.trim()}`);
  const [base, ...repos] = r.stdout.split("\n").filter(Boolean);
  return { base, repos };
}

// "org/repo" from what was typed: org/repo, or a GitHub URL (https or ssh); else null.
export function repoName(text) {
  const t = (text ?? "").trim().replace(/\.git$/, "").replace(/\/$/, "");
  const m = t.match(/^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

// Clones org/repo onto a machine, into <development>/repos/<org>/<repo>.
export async function cloneRepo(machine, _development, repo) {
  // As the org's own account (coord github): its SSH and gh's token for it, then its commit name and email.
  await installCoord(machine);
  const r = await coord(machine, ["github", "clone", repo], { timeout: 300000 });
  if (r.code !== 0) throw new Error(`${r.stderr.trim() || `couldn't clone ${repo}`}${/auth|login|credential|username|403|404|not found/i.test(r.stderr) ? ". Check the name; if it's private, connect the GitHub account that reaches it there (Settings, Hubs)." : ""}`);
}
