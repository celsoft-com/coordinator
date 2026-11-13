// GitHub, signed in once, on the hub (Settings, GitHub): the hub's coord runs gh's own browser sign-in and hands
// back its one-time code, and gh stores the account there. The hub gives every account to each machine agents run
// on itself (coord github give: its token piped into coord there, only fingerprints compared), so the mod only
// reads how that stands. Its status is shared for Settings.

import { shared, setShared } from "herdr";
import { coordJson } from "./install.js";

export const STATUS = "coordinator.github";
export const DEVICE = "https://github.com/login/device";

// { accounts: [{ login, fp }], machines: { name: { at, error, accounts: { login: { state, error } } } }, signIn, error } as last seen.
export const githubStatus = () => shared(STATUS) ?? null;
const publish = (change) => {
  const next = { ...(githubStatus() ?? { accounts: [], machines: {}, signIn: null }), ...change };
  if (JSON.stringify(next) !== JSON.stringify(githubStatus())) setShared(STATUS, next);
};

// The hub's accounts, and how giving them to its machines last went, read from the hub.
export class AccountSync {
  constructor() {
    this.busy = false;
  }

  async tick(hubs) {
    const hub = hubs[0];
    if (this.busy || !hub?.online) return githubStatus();
    this.busy = true;
    try {
      const [mine, machines] = await Promise.all([coordJson(hub.machine, ["github", "accounts"]), coordJson(hub.machine, ["github", "given"])]);
      publish({ accounts: mine.accounts.filter((a) => a.fp).map(({ login, fp }) => ({ login, fp })), machines, error: null });
    } catch (e) {
      publish({ error: String(e?.message ?? e) });
    } finally {
      this.busy = false;
    }
    return githubStatus();
  }
}

// One for the whole mod, so the panel's loop and Settings never read at once.
export const accountSync = new AccountSync();

// The hub's accounts given to its machines now (after a sign-in or sign-out), not at its next round.
const giveNow = (machine, hubs) => coordJson(machine, ["github", "give"], { timeout: 600000 }).catch(() => null).then(() => accountSync.tick(hubs));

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
  await giveNow(machine, hubs);
  return r;
}

// An account signed out on the hub, and on its machines.
export async function signOut(machine, login, hubs) {
  await coordJson(machine, ["github", "forget", login]);
  await giveNow(machine, hubs);
}
