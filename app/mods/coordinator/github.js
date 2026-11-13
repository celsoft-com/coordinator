// GitHub, signed in once, on the hub (Settings, GitHub): the hub's coord runs gh's own browser sign-in and hands
// back its one-time code, and gh stores the account there. The hub gives every account to each machine agents run
// on itself (coord github give: its token piped into coord there, only fingerprints compared), so the mod only
// reads how that stands. Its status is shared for Settings.

import { shared, setShared } from "herdr";
import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";

export const STATUS = "coordinator.github";
export const DEVICE = "https://github.com/login/device";

// { accounts: [{ login, fp }], machines: { name: { at, error, accounts: { login: { state, error } } } }, signIn }: the
// hub's accounts and how giving them to its machines last went, from the hub's State; a sign-in in progress, from
// this computer.
export const githubStatus = () => {
  const s = hubState();
  return { accounts: (s?.github?.accounts ?? []).filter((a) => a.fp).map(({ login, fp }) => ({ login, fp })), machines: s?.given ?? {}, signIn: shared(STATUS)?.signIn ?? null };
};
const publish = ({ signIn }) => {
  if (JSON.stringify(signIn) !== JSON.stringify(shared(STATUS)?.signIn ?? null)) setShared(STATUS, { signIn });
};

// The hub's accounts given to its machines now (after a sign-in or sign-out), not at its next round; State brings
// how it went.
const giveNow = (machine) => coordJson(machine, ["github", "give"], { timeout: 600000 }).catch(() => null);

// gh's browser sign-in on a hub, kept there by its coord server: its one-time code, at once.
export async function startSignIn(machine) {
  publish({ signIn: { machine: machine ?? "", state: "starting", code: null } });
  try {
    const r = await coordJson(machine, ["github", "sign-in"], { timeout: 40000 });
    publish({ signIn: { machine: machine ?? "", state: "waiting", code: r.code } });
    return r;
  } catch (e) {
    publish({ signIn: null });
    throw e;
  }
}

// Where the sign-in on the hub stands; once done, its machines are given the new account.
export async function checkSignIn(machine, hubs) {
  const r = await coordJson(machine, ["github", "sign-in-status"]);
  if (!r || r.state === "waiting" || r.state === "starting") return r;
  publish({ signIn: null });
  if (r.state === "failed") throw new Error(r.error ?? "GitHub's sign-in didn't finish.");
  await giveNow(machine);
  return r;
}

// An account signed out on the hub, and on its machines.
export async function signOut(machine, login, hubs) {
  await coordJson(machine, ["github", "forget", login]);
  await giveNow(machine);
}
