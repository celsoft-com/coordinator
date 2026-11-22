// GitHub, signed in once, on the hub (Settings, GitHub): the hub's coord runs gh's own browser sign-in and hands
// back its one-time code, gh stores the account there, and the hub gives every account to each machine agents run on
// itself (coord github give: its token piped into coord there, only fingerprints compared). The mod only starts the
// sign-in; how it stands, the accounts and how giving them went all come from the hub's State.

import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";
import { githubMissing } from "./shared/derive.js";

export const DEVICE = "https://github.com/login/device";

// { accounts: [{ login, fp, scopes, missing }], machines: { name: { at, error, accounts: { login: { state, error } } } },
// signIn: { state, code, login, error, at, for } | null }: all from the hub's State. `missing`: the scopes Coordinator
// needs that the account's token lacks.
export const githubStatus = () => {
  const s = hubState();
  const missing = new Map(githubMissing(s).map((a) => [a.login, a.missing]));
  return { accounts: (s?.github?.accounts ?? []).filter((a) => a.fp).map(({ login, fp, scopes }) => ({ login, fp, scopes: scopes ?? null, missing: missing.get(login) ?? [] })), machines: s?.given ?? {}, signIn: s?.signIn ?? null };
};

// What lacking each scope Coordinator needs stops.
const STOPS = { repo: "agents can't clone private repos, push or open pull requests", workflow: "pushes that change .github/workflows are refused" };

// What an account's missing scopes stop, in a sentence ("" when it lacks none).
export const missingSays = (missing) => (missing.length ? `Lacks ${missing.join(" and ")}: ${missing.map((x) => STOPS[x]).join("; ")}.` : "");

// The hub's accounts given to its machines now (after a sign-out), not at its next round; State brings how it went.
const giveNow = () => coordJson(["github", "give"], { timeout: 600000 }).catch(() => null);

// gh's browser sign-in on a hub, kept there by its coord server: its one-time code, at once. With a login: that
// account signed in again to grant the scopes it lacks.
export const startSignIn = (login = null) => coordJson(["github", "sign-in", ...(login ? ["--login", login] : [])], { timeout: 40000 });

// An account signed out on the hub, and on its machines.
export async function signOut(login) {
  await coordJson(["github", "forget", login]);
  await giveNow();
}
