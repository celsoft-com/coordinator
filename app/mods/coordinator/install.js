// The hub's API, as the mod reaches it: every coord command on the hub through it, as the user, and the mod's own copy
// of the hub's code brought there through it. Only before a server answers does bootstrap.js reach the hub itself.

import { machineLabel, machineKey } from "./machine.js";
import { settings, hubOf } from "./store.js";
import { COORD_HOME, LABEL, SHIM, slotOf } from "./shared.js";
import { coordFiles, installCoord, connectApi, startServer, coordThere } from "./bootstrap.js";

export { SHIM };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The hub's API, as this computer reaches it: { url, token } for a machine whose hub gave this mod a token.
const apiOf = (machine) => settings().api?.[machineKey(machine)] ?? null;

// One coord command on the hub through its API: { code, stdout, stderr }. A refused token (another computer took a
// new one) gets this computer a new one, once. A server restarting on new code (503) is waited for, a second at a
// time, up to a minute; one not answering at all is started (bootstrap.js), once.
async function callApi(machine, args, timeout, input, again = true, started = false, waits = 0) {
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
    return callApi(machine, args, timeout, input, false, started, waits);
  }
  if (res?.status === 503 && waits < 60) {
    await sleep(1000);
    return callApi(machine, args, timeout, input, again, started, waits + 1);
  }
  if (error && !started) {
    await startServer(machine);
    return callApi(machine, args, timeout, input, again, true, waits);
  }
  if (error) return { code: 1, stdout: "", stderr: `couldn't reach the hub's API at ${api.url}: ${error?.message ?? error}` };
  if (!res.ok) return { code: 1, stdout: "", stderr: res.status === 503 ? "the hub's server is restarting on new code; try again" : `the hub's API answered ${res.status}` };
  return res.json();
}

// The hub's coord made this mod's copy: sent through its API (installed whole as a Version, its server restarting on
// it); put there through Herdr instead (bootstrap.js) whenever that fails, however it fails (no hub serving yet, one
// too old to take it, or coord there unable to start), but never when the hub refused the copy itself.
async function bringCode(machine) {
  if (apiOf(machine)) {
    const all = await coordFiles();
    const r = await callApi(machine, ["hub", "code"], 120000, JSON.stringify({ files: all.map(([path, text]) => ({ path, text })) }))
      .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
    if (r.code === 0) return;
    if (/^Not installed:/.test(r.stderr.trim())) throw new Error(`the hub refused this mod's copy of coord: ${r.stderr.trim()}`);
  }
  await installCoord(machine);
}

// The first call to a hub after the mod loads (a coord command or a GET) waits for coord there to be this mod's, so
// the hub never serves the mod from older code.
const current = new Map();
const currentOn = (machine) => {
  const key = machineKey(machine);
  if (!current.has(key)) current.set(key, bringCode(machine).catch((e) => { current.delete(key); throw e; }));
  return current.get(key);
};

// A GET from the hub's API as the user ({ url, token }; connecting first, and once more when the token's refused):
// its JSON, or an error when the hub can't answer.
export async function hubGet(machine, path, { again = true } = {}) {
  await currentOn(machine);
  if (!apiOf(machine)) await connectApi(machine);
  const api = apiOf(machine);
  const res = await fetch(`${api.url}${path}`, { headers: { authorization: `Bearer ${api.token}` } });
  if (res.status === 401 && again) {
    await connectApi(machine);
    return hubGet(machine, path, { again: false });
  }
  if (!res.ok) throw new Error(`the hub's API answered ${res.status}`);
  return res.json();
}

// The hub's web address, as this computer reaches it, its API connected first if it isn't yet.
export async function hubUrl(machine) {
  if (!apiOf(machine)) await connectApi(machine);
  return apiOf(machine).url;
}

// Runs coord with its arguments (within timeout ms) on the hub, through its API (connecting first when this computer
// has no token for it), given input on its stdin. A machine that isn't the chosen hub yet (one being set up as one)
// is only asked coord's system work, through Herdr (bootstrap.js).
export async function coord(machine, args, { timeout = 60000, input } = {}) {
  if (!hubOf(machine)) return coordThere(machine, args, timeout);
  await currentOn(machine);
  if (!apiOf(machine)) await connectApi(machine);
  return callApi(machine, args, timeout, input);
}

// coord current on the hub and its server running, so it watches its landings even after a restart.
export async function keepCurrent(machine) {
  await bringCode(machine);
  const r = await coord(machine, ["status"]);
  if (r.code !== 0) throw new Error(`coord on ${machineLabel(machine)}: ${r.stderr.trim()}`);
}

// Whether an agent's terminal is Coordinator's, with everything an agent gets: its own start labelled it with its
// slot; or, started before that label, its argv runs coord's start and it started in a slot's worktree (where that
// start can run).
export const briefed = (term) => Boolean(term?.labels?.[LABEL.slot]) || ((term?.argv ?? []).some((x) => String(x).includes(`${COORD_HOME}/bin`)) && Boolean(slotOf(term?.cwd)));

// coord's JSON answer, or its refusal as an error.
export async function coordJson(machine, args, options) {
  const r = await coord(machine, [...args, "--json"], options);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `coord ${args.join(" ")} failed`);
  return JSON.parse(r.stdout);
}
