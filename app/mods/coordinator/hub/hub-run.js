// A command of the hub's run in a process of its own, started only by the hub's server (a landing, a slow request,
// the landings watched, skills applied, accounts given), never on anyone's PATH: coord itself does only system work.
import { runProcess } from "../worker/coord.js";

await runProcess(process.argv.slice(2), { hub: true });
