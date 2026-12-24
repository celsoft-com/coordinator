// The hub command: how the user's app finds this machine's hub, sets it up and reaches it (coord.js main).

import { existsSync } from "node:fs";
import { HUB } from "./issues.js";
import { USAGE, fail, failed, flags, print } from "./run.js";
import { call } from "./server-link.js";

// A new token for the user's mod to reach this hub's API with, printed once; the one before stops working.
async function token() {
  const api = await import("../hub/api.js");
  try {
    const r = api.newToken();
    await call("listenApi", {});
    print(JSON.stringify(r));
  } catch (e) {
    failed(e);
  }
}

// The address of the hub's API, for the mod, through Herdr, when it can't reach the address it kept.
async function url() {
  if (!existsSync(HUB)) fail("This machine isn't the hub.", 6);
  try {
    const r = (await import("../hub/api.js")).reach();
    if (!r) fail("The hub's API isn't set up yet: it has no token.", 3);
    print(JSON.stringify(r));
  } catch (e) {
    failed(e);
  }
}

// Run by the hub's server once its API listens: its address recorded, and when it moved, everything holding the
// old one brought onto it.
async function address() {
  try {
    print(JSON.stringify(await (await import("../hub/moved.js")).checkAddress()));
  } catch (e) {
    failed(e);
  }
}

// The hub's own settings, from its State; --set <json> changes some (a null takes one out), keeping the rest.
async function settings(args) {
  const { hubSettings, setHubSettings } = await import("./hub-settings.js");
  const f = flags(args.slice(1));
  try {
    print(JSON.stringify(f.set ? setHubSettings(JSON.parse(f.set)) : hubSettings()));
  } catch (e) {
    failed(e);
  }
}

// A code to pair the user's browser with this hub's pages (its documents), good once for 10 minutes, and the hub's
// page to type it on; the code before stops working.
async function pair() {
  const pages = await import("../hub/pages.js");
  try {
    const r = (await import("../hub/api.js")).reach();
    if (!r) fail("The hub's API isn't set up yet: it has no token.", 3);
    print(JSON.stringify({ ...pages.newCode(), url: `${r.url}/docs/` }));
  } catch (e) {
    failed(e);
  }
}

async function key(args) {
  const { hubKey } = await import("./machines.js");
  const key = hubKey();
  print(args.includes("--json") ? JSON.stringify({ key }) : key);
}

async function hub(args) {
  if (args[0] === "token") return token();
  if (args[0] === "url") return url();
  if (args[0] === "address") return address();
  if (args[0] === "settings") return settings(args);
  if (args[0] === "pair") return pair();
  if (args[0] === "key") return key(args);
  fail(USAGE, 2);
}

export default { hub };
