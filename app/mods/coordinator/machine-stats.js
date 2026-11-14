// A machine's resources as the Machines panel shows them: memory, swap, disk and load, each how much is used (0 to
// 1), what's left in words, the throttle's lower and upper limits on it, and a tone by which it has crossed. Pure.

import { THROTTLE_LIMITS } from "./shared.js";

const GB = 1024 ** 3;
const gb = (n) => `${(n / GB).toFixed(1)} GB`;
const past = (used, marks) => (marks.length && used >= marks[1] ? "blocked" : marks.length && used >= marks[0] ? "ansi3" : "accent");

// [{ name, used, value, marks, tone }] from a reading: { memory: { total, available }, swap, disk: { free, total },
// load: { now, cores } } (bytes), any part missing left out.
export function statRows(r, limits = THROTTLE_LIMITS) {
  const rows = [];
  if (r.memory) {
    const used = 1 - r.memory.available / r.memory.total;
    const marks = [1 - limits.soft.available, 1 - limits.hard.available];
    rows.push({ name: "Memory", used, value: `${gb(r.memory.available)} free`, marks, tone: past(used, marks) });
  }
  if (r.memory && r.swap !== undefined) {
    const used = r.swap / r.memory.total;
    const marks = [limits.soft.swap, limits.hard.swap];
    rows.push({ name: "Swap", used, value: `${gb(r.swap)} in use`, marks, tone: past(used, marks) });
  }
  if (r.disk) rows.push({ name: "Disk", used: 1 - r.disk.free / r.disk.total, value: `${gb(r.disk.free)} free`, marks: [], tone: "accent" });
  if (r.load) rows.push({ name: "Load", used: r.load.now / r.load.cores, value: `${r.load.now.toFixed(1)} on ${r.load.cores} cores`, marks: [], tone: "accent" });
  return rows;
}

// How the throttle stands on a machine, as a badge's words and tone: null when all's well.
export const levelBadge = (level) => ({ soft: ["Short", "warning"], hard: ["Nearly out", "danger"] })[level] ?? null;
