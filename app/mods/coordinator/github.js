// GitHub, signed in once, on the hub (Settings, GitHub): the hub's coord runs gh's own browser sign-in and hands
// back its one-time code, gh stores the account there, and the hub gives every account to each machine agents run on
// itself (coord github give: its token piped into coord there, only fingerprints compared). The mod only starts the
// sign-in; how it stands, the accounts and how giving them went all come from the hub's State.

import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";

export const DEVICE = "https://github.com/login/device";

// { accounts: [{ login, fp }], machines: { name: { at, error, accounts: { login: { state, error } } } }, signIn: {
// state, code, login, error, at } | null }: all from the hub's State.
export const githubStatus = () => {
  const s = hubState();
  return { accounts: (s?.github?.accounts ?? []).filter((a) => a.fp).map(({ login, fp }) => ({ login, fp })), machines: s?.given ?? {}, signIn: s?.signIn ?? null };
};

// The hub's accounts given to its machines now (after a sign-out), not at its next round; State brings how it went.
const giveNow = (machine) => coordJson(machine, ["github", "give"], { timeout: 600000 }).catch(() => null);

// gh's browser sign-in on a hub, kept there by its coord server: its one-time code, at once.
export const startSignIn = (machine) => coordJson(machine, ["github", "sign-in"], { timeout: 40000 });

// An account signed out on the hub, and on its machines.
export async function signOut(machine, login, hubs) {
  await coordJson(machine, ["github", "forget", login]);
  await giveNow(machine);
}
