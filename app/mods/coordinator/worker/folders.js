// Where coord keeps its things on a machine, each worked out when asked, never as a module loads: under `home`, this
// process's own unless given. The one place these are said for worker/ and hub/. Run by Node, never loaded by the mod.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Coord's state on a machine, the hub's own folder in it, and the hub's server's socket.
export const STATE = (home = homedir()) => join(home, ".local/state/coordinator");
export const HUB = (home) => join(STATE(home), "hub");
export const SOCKET = (home) => join(STATE(home), "coord.sock");

// Whether this machine is the hub: it has the hub's folder.
export const isHub = (home) => existsSync(HUB(home));
