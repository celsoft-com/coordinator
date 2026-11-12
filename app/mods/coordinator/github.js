// GitHub for every hub, signed in once: the user signs in to gh on this computer (from Settings, GitHub), and each
// account is piped from here to every hub's gh (gh's output into hc exec's input, then coord github receive's), so
// a token is never an argument anywhere, never kept by the mod, and never shown; only fingerprints are compared.
// Hubs keep a copy in their own gh, since they land and watch PRs while this computer is off. Kept current on the
// panel's loop: a hub missing an account, or holding an older token, is sent it; one this computer signed out of
// is signed out there too. Its status is shared for Settings and the setup check.

import { exec, hc, appHome, shared, setShared } from "herdr";
import { coordJson } from "./install.js";
import { machineKey, userShell } from "./machine.js";
import { COORD_HOME } from "./shared.js";

export const STATUS = "coordinator.github";
export const DEVICE = "https://github.com/login/device";
const NO_TOKEN = "e3b0c44298fc1c14"; // the fingerprint of nothing: an account gh lists without a token

// This computer's accounts: "login<TAB>fingerprint" each, or "nogh". The token goes from gh to the hash, by pipe.
const LOCAL = `command -v gh >/dev/null 2>&1 || { echo nogh; exit 0; }
gh auth status --hostname github.com 2>&1 | sed -n 's/.*account \\([^ ]*\\).*/\\1/p' | while read -r l; do
  fp=$(gh auth token --hostname github.com --user "$l" 2>/dev/null | tr -d '\\n' | { shasum -a 256 2>/dev/null || sha256sum; } | cut -c1-16)
  printf '%s\\t%s\\n' "$l" "$fp"
done`;

// One account ($1) to a hub ($2): gh's output here into the hub's coord, through herdr-core's own connection.
const SEND = `HC=$(command -v hc || echo "$HOME/.local/bin/hc")
gh auth token --hostname github.com --user "$1" | "$HC" exec -i --on "$2" --timeout 60 -- sh -c "$3" sh "$1"`;
const RECEIVE = `exec "$HOME/${COORD_HOME}/bin/coord" github receive "$1" --json`;

// The sign-in: gh's browser sign-in, run in a hidden herdr-core terminal here (it waits for the user's approval,
// longer than any exec should, and an exec's children end with it), its words and then its exit in a file ($1),
// with the user's shell's PATH ($2) so gh is found.
const SIGN_IN_TERMINAL = "coordinator-github-sign-in";
const SIGN_IN = `[ -n "$2" ] && PATH="$2:$PATH" && export PATH
GH_BROWSER=true BROWSER=true gh auth login --hostname github.com --web >"$1" 2>&1 </dev/null
echo "coord-exit:$?" >>"$1"`;
// The file once it shows a pattern ($2), or after 20 seconds: short, so one exec never holds up the next.
const WAIT = `i=0; while [ $i -lt 80 ]; do grep -Eq "$2" "$1" 2>/dev/null && break; sleep 0.25; i=$((i+1)); done; cat "$1" 2>/dev/null`;
const SIGN_IN_MS = 10 * 60_000;

// { gh, accounts: [{ login, fp }], hubs: { key: { at, error, accounts: { login: { state, error } } } }, signIn } as last seen.
export const githubStatus = () => shared(STATUS) ?? null;
const publish = (change) => {
  const next = { ...(githubStatus() ?? { gh: null, accounts: [], hubs: {}, signIn: null }), ...change };
  if (JSON.stringify(next) !== JSON.stringify(githubStatus())) setShared(STATUS, next);
};

export async function localAccounts() {
  const r = await exec("sh", ["-c", LOCAL]);
  if (r.stdout.trim() === "nogh") return { gh: false, accounts: [] };
  const accounts = r.stdout.split("\n").filter(Boolean).map((l) => l.split("\t")).map(([login, fp]) => ({ login, fp: fp && fp !== NO_TOKEN ? fp : null }));
  return { gh: true, accounts };
}

export async function sendAccount(machine, login) {
  const r = await exec("sh", ["-c", SEND, "sh", login, machine, RECEIVE], { timeout: 90000 });
  if (r.code !== 0) throw new Error((r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`).split("\n").pop());
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

export class AccountSync {
  constructor() {
    this.busy = false;
  }

  // Every online hub (but this computer, whose gh is the source) given what it lacks, and rid of what was signed out.
  async tick(hubs) {
    if (this.busy) return githubStatus();
    this.busy = true;
    try {
      const local = await localAccounts();
      publish(local);
      const out = {};
      for (const h of hubs.filter((h) => h.online && h.machine)) out[machineKey(h.machine)] = await this.hub(h.machine, local.accounts);
      publish({ hubs: out });
    } catch (e) {
      publish({ error: String(e?.message ?? e) });
    } finally {
      this.busy = false;
    }
    return githubStatus();
  }

  async hub(machine, accounts) {
    let there;
    try {
      there = await coordJson(machine, ["github", "accounts"]);
    } catch (e) {
      return { at: Date.now(), error: String(e?.message ?? e), accounts: {} };
    }
    const fps = new Map(there.accounts.map((a) => [a.login, a.fp]));
    const states = {};
    for (const a of accounts.filter((a) => a.fp)) {
      if (fps.get(a.login) === a.fp) {
        states[a.login] = { state: "ok" };
        continue;
      }
      try {
        await sendAccount(machine, a.login);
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

// gh's browser sign-in on this computer: `onCode(code)` once gh gives its one-time code (for the user to paste on
// GitHub's page), then resolves once they've approved it, or rejects. A sign-in still running from before is ended.
export async function signIn(onCode) {
  const file = `${appHome()}/coordinator/gh-sign-in.txt`;
  const wait = async (pattern) => (await exec("sh", ["-c", WAIT, "sh", file, pattern], { timeout: 30000 })).stdout;
  await hc(["kill", SIGN_IN_TERMINAL]).catch(() => null);
  await hc(["rm", SIGN_IN_TERMINAL]).catch(() => null);
  // Herdr's fs has no rm: a fresh file through the shell, so an old one's code is never read.
  await exec("sh", ["-c", 'mkdir -p "$(dirname "$1")" && rm -f "$1"', "sh", file]);
  publish({ signIn: { state: "starting", code: null } });
  const { path } = await userShell(null);
  const started = await hc(["run", "--bg", "--no-parent", "--no-notify", "--name", SIGN_IN_TERMINAL, "--", "sh", "-c", SIGN_IN, "sh", file, path ?? ""]);
  if (started.code !== 0) {
    publish({ signIn: null });
    throw new Error(`Couldn't start gh's sign-in: ${(started.stderr || started.stdout).trim()}`);
  }
  let text = await wait("one-time code|coord-exit:");
  const code = text.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
  if (code) {
    publish({ signIn: { state: "waiting", code } });
    onCode(code);
  }
  const until = Date.now() + SIGN_IN_MS;
  while (!/coord-exit:/.test(text) && Date.now() < until) text = await wait("coord-exit:");
  const exit = text.match(/coord-exit:(\d+)/)?.[1];
  await hc(["rm", SIGN_IN_TERMINAL]).catch(() => null);
  await exec("rm", ["-f", file]);
  if (exit !== "0") {
    await hc(["kill", SIGN_IN_TERMINAL]).catch(() => null);
    publish({ signIn: null });
    const said = text.split("\n").filter((l) => l.trim() && !/^coord-exit:|one-time code|Open this URL|clipboard|exit status/.test(l)).pop();
    throw new Error(exit === undefined ? "GitHub's sign-in wasn't approved within 10 minutes." : said || `gh's sign-in failed (exit ${exit}).`);
  }
  publish({ signIn: null });
}

// An account signed out here; the hubs that got it from here are signed out at the next sync.
export async function signOut(login) {
  const r = await exec("gh", ["auth", "logout", "--hostname", "github.com", "--user", login]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `gh auth logout failed (${r.code})`);
}

// gh on this computer, with Homebrew.
export async function installGh() {
  const r = await exec("sh", ["-c", "command -v brew >/dev/null 2>&1 || { echo 'Homebrew isn'\\''t installed: install gh from cli.github.com.' >&2; exit 3; }; brew install gh"], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `brew install gh failed (${r.code})`);
}
