// The hub's API, as the mod reaches it: every coord command on the hub through it, as the user, and the mod's own copy
// of the hub's code brought there through it. Only before a server answers does bootstrap.js reach the hub itself.

import { machineLabel, machineKey } from "./machine.js";
import { settings, hub } from "./store.js";
import { COORD_HOME, LABEL, SHIM, slotOf } from "./shared/shared.js";
import { installCoord, connectApi, startServer, coordThere, readdress } from "./bootstrap.js";

export { SHIM };


// The hub's API, as this computer reaches it: { url, token } for a machine whose hub gave this mod a token.
const apiOf = (machine) => settings().api?.[machineKey(machine)] ?? null;

// One coord command on the hub through its API: { code, stdout, stderr }. A refused token (another computer took a
// new one) gets this computer a new one, once. A server restarting on new code (503) says so, to try again; one not
// answering at all at the address kept is asked its address through Herdr, once, and tried there when that moved,
// else started (bootstrap.js), once.
async function callApi(machine, args, timeout, input, again = true, started = false) {
  const api = apiOf(machine);
  let res = null;
  let error = null;
  try {
    res = await fetch(`${api.url}/coord`, { method: "POST", headers: { authorization: `Bearer ${api.token}`, "content-type": "application/json" }, body: JSON.stringify({ args, input }) });
  } catch (e) {
    error = e;
  }
  if (res?.status === 401 && again) {
    await connectApi(machine);
    return callApi(machine, args, timeout, input, false, started);
  }
  if (error && !started) {
    if (await readdress(machine)) return callApi(machine, args, timeout, input, again, true);
    await startServer(machine);
    return callApi(machine, args, timeout, input, again, true);
  }
  if (error) return { code: 1, stdout: "", stderr: `couldn't reach the hub's API at ${api.url}: ${error?.message ?? error}` };
  if (!res.ok) return { code: 1, stdout: "", stderr: res.status === 503 ? "the hub's server is restarting on new code; try again" : `the hub's API answered ${res.status}` };
  return res.json();
}

// The hub's coord made this mod's copy, through Herdr (bootstrap.js), unless the hub's is newer; a new copy installed,
// the hub's server is brought up on it at once (coord's status there stops one running older code). `copying()` is
// called when the copy begins, which takes a while.
async function bringCode(machine, copying) {
  if ((await installCoord(machine, { copying })).changed) await coordThere(machine, ["status"], 60000);
}

// The chosen hub's machine; a call to the hub with none chosen fails, saying so.
function hubMachine() {
  const h = hub();
  if (!h) throw new Error("No hub chosen: choose one in Settings, Hub.");
  return h.machine ?? null;
}

// The first call to a hub after the mod loads (a coord command or a GET) waits for coord there to be this mod's, so
// the hub never serves the mod from older code. Its host calls belong to the view that made that call, and Herdr
// never settles them once that view closes, so every call after would wait for ever: `checkAgain` drops a check not
// settled yet, for the next call to make afresh (a check finding coord there current is quick and changes nothing).
const current = new Map();
const currentOn = (machine, copying) => {
  const key = machineKey(machine);
  if (!current.has(key)) {
    const check = { settled: false };
    check.promise = bringCode(machine, copying).then(
      () => { check.settled = true; },
      (e) => { if (current.get(key) === check) current.delete(key); throw e; },
    );
    current.set(key, check);
  }
  return current.get(key).promise;
};
export function checkAgain() {
  for (const [key, check] of current) if (!check.settled) current.delete(key);
}

// How often State's reads, finding the hub's API not answering where it is, start its server (coord's status there):
// the hub rebooted or its server's terminal ended while this app stayed open.
export const START_MS = 30_000;
const startedAt = new Map();
async function startNow(machine) {
  const key = machineKey(machine);
  if (Date.now() - (startedAt.get(key) ?? -Infinity) < START_MS) return false;
  startedAt.set(key, Date.now());
  return (await startServer(machine).catch(() => null))?.code === 0;
}

// A GET from the hub's API as the user ({ url, token }; connecting first, and once more when the token's refused):
// its JSON, or an error when the hub can't answer. Not answered where the hub is, its server is started (at most once
// every START_MS) and asked again. `copying()`: called if the hub's coord is first brought onto this mod's version.
export async function hubGet(path, { again = true, copying } = {}) {
  const machine = hubMachine();
  await currentOn(machine, copying);
  if (!apiOf(machine)) await connectApi(machine);
  const api = apiOf(machine);
  let res;
  try {
    res = await fetch(`${api.url}${path}`, { headers: { authorization: `Bearer ${api.token}` } });
  } catch (e) {
    // Not answering at the address kept: tried once more where the hub says it is now, when that moved, else after
    // starting its server through Herdr. Still out of reach, it's marked so: the hub away, not a fault in Coordinator.
    if (again && (await readdress(machine).catch(() => false))) return hubGet(path, { again: false });
    if (again && (await startNow(machine))) return hubGet(path, { again: false });
    throw Object.assign(new Error(String(e?.message ?? e)), { unreachable: true, cause: e });
  }
  if (res.status === 401 && again) {
    await connectApi(machine);
    return hubGet(path, { again: false });
  }
  if (!res.ok) throw new Error(`the hub's API answered ${res.status}`);
  return res.json();
}

// The hub's web address, as this computer reaches it, its API connected first if it isn't yet.
export async function hubUrl() {
  const machine = hubMachine();
  if (!apiOf(machine)) await connectApi(machine);
  return apiOf(machine).url;
}

// Runs coord with its arguments (within timeout ms) on the hub, through its API (connecting first when this computer
// has no token for it), given input on its stdin. Only bootstrap.js runs coord on a machine itself.
export async function coord(args, { timeout = 60000, input } = {}) {
  const machine = hubMachine();
  await currentOn(machine);
  if (!apiOf(machine)) await connectApi(machine);
  return callApi(machine, args, timeout, input);
}

// coord run on the hub as it is, never brought onto this mod's version first: only for reporting this mod's errors
// (errors.js), which matter most when the two differ.
export async function coordAsIs(args, { timeout = 60000, input } = {}) {
  const machine = hubMachine();
  if (!apiOf(machine)) await connectApi(machine);
  return callApi(machine, args, timeout, input);
}

// coord current on the hub and its server running, so it watches its landings even after a restart.
export async function keepCurrent() {
  const machine = hubMachine();
  await bringCode(machine);
  const r = await coord(["status"]);
  if (r.code !== 0) throw new Error(`coord on ${machineLabel(machine)}: ${r.stderr.trim()}`);
}

// Whether an agent's terminal is Coordinator's, with everything an agent gets: its own start labelled it with its
// slot; or, started before that label, its argv runs coord's start and it started in a slot's worktree (where that
// start can run).
export const briefed = (term) => Boolean(term?.labels?.[LABEL.slot]) || ((term?.argv ?? []).some((x) => String(x).includes(`${COORD_HOME}/bin`)) && Boolean(slotOf(term?.cwd)));

// coord's JSON answer, or its refusal as an error marked `refused`: the hub's answer, never reported from the mod,
// since a bug behind one is in the hub's own log already.
export async function coordJson(args, options) {
  const r = await coord([...args, "--json"], options);
  if (r.code !== 0) throw Object.assign(new Error(r.stderr.trim() || `coord ${args.join(" ")} failed`), { refused: true, code: r.code });
  return JSON.parse(r.stdout);
}
