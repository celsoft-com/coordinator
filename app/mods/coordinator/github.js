// GitHub for every hub, signed in once. The user signs in on one hub, its home (Settings, GitHub): that hub's coord
// runs gh's own browser sign-in and hands back its one-time code, and gh stores the account there. Every other hub
// gets each account from the home: gh's output there piped, through herdr-core's connections, into coord github
// receive's input on the other (never an argument, never kept by the mod, never shown; only fingerprints are
// compared). Kept current on the panel's loop: a hub missing an account, or holding an older token, is sent it;
// one signed out at the home is signed out there too. Its status is shared for Settings and the hubs' rows.

import { exec, shared, setShared } from "herdr";
import { coordJson } from "./install.js";
import { machineKey } from "./machine.js";
import { COORD_HOME } from "./shared.js";
import { settings, writeLocal, publish as publishSettings } from "./store.js";

export const STATUS = "coordinator.github";
export const DEVICE = "https://github.com/login/device";

// One account ($1) from the home ($3, "" for this computer) to a hub ($2): gh's output into the hub's coord.
const SEND = `HC=$(command -v hc || echo "$HOME/.local/bin/hc")
from() { if [ -n "$3" ]; then "$HC" exec --on "$3" --timeout 60 -- gh auth token --hostname github.com --user "$1"; else gh auth token --hostname github.com --user "$1"; fi; }
to() { if [ -n "$2" ]; then "$HC" exec -i --on "$2" --timeout 60 -- sh -c "$4" sh "$1"; else sh -c "$4" sh "$1"; fi; }
from "$@" | to "$@"`;
const RECEIVE = `exec "$HOME/${COORD_HOME}/bin/coord" github receive "$1" --json`;

// { home, accounts: [{ login, fp }], hubs: { key: { at, error, accounts: { login: { state, error } } } }, signIn } as last seen.
export const githubStatus = () => shared(STATUS) ?? null;
const publish = (change) => {
  const next = { ...(githubStatus() ?? { home: null, accounts: [], hubs: {}, signIn: null }), ...change };
  if (JSON.stringify(next) !== JSON.stringify(githubStatus())) setShared(STATUS, next);
};

// The hub the user signs in on (its machine, null for this computer), or undefined before they first have.
export const homeHub = () => {
  const home = settings().github?.home;
  return home === undefined ? undefined : home || null;
};
async function setHome(machine) {
  const next = { ...settings(), github: { ...(settings().github ?? {}), home: machine ?? "" } };
  await writeLocal(next);
  publishSettings(next);
}

export async function sendAccount(home, machine, login) {
  const r = await exec("sh", ["-c", SEND, "sh", login, machine ?? "", home ?? "", RECEIVE], { timeout: 150000 });
  if (r.code !== 0) throw new Error((r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`).split("\n").pop());
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

export class AccountSync {
  constructor() {
    this.busy = false;
  }

  // Every other online hub given what the home has and it lacks, and rid of what the home no longer has.
  async tick(hubs) {
    if (this.busy) return githubStatus();
    const home = homeHub();
    if (home === undefined) return publish({ home: undefined, accounts: [], hubs: {} }), githubStatus();
    this.busy = true;
    try {
      const at = hubs.find((h) => machineKey(h.machine) === machineKey(home));
      if (!at?.online) {
        publish({ home, error: "Your GitHub hub is out of reach: accounts reach other hubs once it's back." });
        return githubStatus();
      }
      const source = await coordJson(home, ["github", "accounts"]);
      const accounts = source.accounts.filter((a) => a.fp).map(({ login, fp }) => ({ login, fp }));
      publish({ home, accounts, error: null });
      const out = { [machineKey(home)]: { at: Date.now(), error: null, accounts: Object.fromEntries(accounts.map((a) => [a.login, { state: "ok" }])) } };
      for (const h of hubs.filter((h) => h.online && machineKey(h.machine) !== machineKey(home))) out[machineKey(h.machine)] = await this.hub(home, h.machine, accounts);
      publish({ hubs: out });
    } catch (e) {
      publish({ error: String(e?.message ?? e) });
    } finally {
      this.busy = false;
    }
    return githubStatus();
  }

  async hub(home, machine, accounts) {
    let there;
    try {
      there = await coordJson(machine, ["github", "accounts"]);
    } catch (e) {
      return { at: Date.now(), error: String(e?.message ?? e), accounts: {} };
    }
    const fps = new Map(there.accounts.map((a) => [a.login, a.fp]));
    const states = {};
    for (const a of accounts) {
      if (fps.get(a.login) === a.fp) {
        states[a.login] = { state: "ok" };
        continue;
      }
      try {
        await sendAccount(home, machine, a.login);
        states[a.login] = { state: "ok" };
      } catch (e) {
        states[a.login] = { state: "failed", error: String(e?.message ?? e) };
      }
    }
    for (const login of there.received.filter((l) => !accounts.some((a) => a.login === l))) await coordJson(machine, ["github", "forget", login]).catch(() => null);
    return { at: Date.now(), error: null, accounts: states };
  }
}

// One for the whole mod, so the panel's loop and Settings never send at once.
export const accountSync = new AccountSync();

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

// Where the sign-in on that hub stands; once done, that hub is the home and every other hub is brought up to date.
export async function checkSignIn(machine, hubs) {
  const r = await coordJson(machine, ["github", "sign-in-status"]);
  if (!r || r.state === "waiting" || r.state === "starting") return r;
  publish({ signIn: null });
  if (r.state === "failed") throw new Error(r.error ?? "GitHub's sign-in didn't finish.");
  await setHome(machine);
  await accountSync.tick(hubs);
  return r;
}

// An account signed out at the home; the other hubs are signed out of it at the next sync.
export async function signOut(machine, login) {
  await coordJson(machine, ["github", "forget", login]);
}
