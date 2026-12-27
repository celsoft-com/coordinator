// The stand-in hc's file (<home>/.fake-hc.json, helpers.js), changed as herdr-core's own state changes: whole, and while
// holding the lock each hc call holds, so a change is never lost to one running meanwhile, nor one's to it. The one way
// a test changes it. Scripts a test runs in a process of their own import it from HC_FILE.
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const HC_FILE = import.meta.url;

// `change` given what the file holds, to change in place; its answer.
export function editHc(home, change) {
  const file = join(home, ".fake-hc.json");
  const lock = `${file}.lock`;
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (i > 2000) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try {
    const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { machines: [] };
    const answer = change(state);
    writeFileSync(`${file}.tmp`, JSON.stringify(state));
    renameSync(`${file}.tmp`, file);
    return answer;
  } finally {
    rmdirSync(lock);
  }
}

// Some fields of the terminal at `address` set.
export const setTerminal = (home, address, fields) => editHc(home, (s) => void Object.assign(s.terminals.find((t) => t.address === address), fields));
