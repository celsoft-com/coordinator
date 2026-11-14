// Repo names from what people type.

// "org/repo" from what was typed: org/repo, or a GitHub URL (https or ssh); else null.
export function repoName(text) {
  const t = (text ?? "").trim().replace(/\.git$/, "").replace(/\/$/, "");
  const m = t.match(/^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  return m ? `${m[1]}/${m[2]}` : null;
}
