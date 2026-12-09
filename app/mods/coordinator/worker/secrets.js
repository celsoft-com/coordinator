// Repo Secrets' env file format, as the hub's store writes and reads it, and a value-free check of a name.

import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// A value written bare when a shell reads it back unchanged; else single-quoted.
const BARE = /^[A-Za-z0-9_./:@%+=,-]*$/;
const quote = (v) => (BARE.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`);

// Each NAME=value in an env file, as sh reads it: bare, 'single' or "double" quoted (several may join), an `export`
// before it, a `#` comment after it.
export function parse(text) {
  const out = new Map();
  let i = 0;
  const line = /[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=/y;
  while (i < text.length) {
    line.lastIndex = i;
    const m = line.exec(text);
    if (!m) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    i = line.lastIndex;
    let v = "";
    while (i < text.length && text[i] !== "\n") {
      const c = text[i];
      if (c === "'") {
        const end = text.indexOf("'", i + 1);
        v += text.slice(i + 1, end < 0 ? text.length : end);
        i = end < 0 ? text.length : end + 1;
      } else if (c === '"') {
        i++;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === "\\" && '"\\$`'.includes(text[i + 1])) i++;
          v += text[i++];
        }
        i++;
      } else if (c === "\\" && i + 1 < text.length) {
        v += text[i + 1];
        i += 2;
      } else if (c === " " || c === "\t") {
        break;
      } else {
        v += c;
        i++;
      }
    }
    const nl = text.indexOf("\n", i);
    i = nl < 0 ? text.length : nl + 1;
    out.set(m[1], v);
  }
  return out;
}

export const format = (values) => [...values].map(([n, v]) => `${n}=${quote(String(v))}\n`).join("");

// A file only its owner reads, in a folder only its owner opens, replaced whole.
export function writePrivate(file, text) {
  const dir = join(file, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(`${file}.coord`, text, { mode: 0o600 });
  chmodSync(`${file}.coord`, 0o600);
  renameSync(`${file}.coord`, file);
}
