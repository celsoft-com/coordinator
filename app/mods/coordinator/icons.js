// Group icons drawn from Lucide's library (shared/icons.js). Herdr's svg() draws only files, so each icon is unpacked
// into the app's folder under its Lucide version, once, as it's first needed: the whole library as a picker opens, a
// group's own as the panel draws it. The one place they're written; a new version's folder replaces the old.

import * as fs from "fs/promises";
import { appHome } from "herdr";
import { ICONS_VERSION, iconName, iconNames, iconSvg, isIcon } from "./shared/icons.js";

const FOLDER = "coordinator/icons";
const PLAIN = "mods/coordinator/group.svg";
// Written once every icon of a version is there.
const ALL = ".all";
// Files written at once, under Herdr's limit on a mod's outstanding host calls.
const BATCH = 16;

const base = () => `${appHome()}/${FOLDER}`;
const dir = () => `${base()}/${ICONS_VERSION}`;
const file = (name) => `${dir()}/${name}.svg`;

// The icons known unpacked this load, and whether every one is.
const known = new Set();
let whole = false;
let pruned = false;

// The path svg() draws an icon from (a Lucide name, or a group's saved key), once it's unpacked; else the plain people
// icon, which is also a group's with none.
export function iconPath(key) {
  const name = iconName(key);
  return name && (whole || known.has(name)) ? `${FOLDER}/${ICONS_VERSION}/${name}.svg` : PLAIN;
}

export const unpackedAll = () => whole;

// The folder made, any other version's taken away (once a load), and the files it holds.
async function prepare() {
  await fs.mkdir(dir(), { recursive: true });
  if (!pruned) {
    for (const v of await fs.readdir(base())) {
      if (v === ICONS_VERSION) continue;
      const old = `${base()}/${v}`;
      for (const f of await fs.readdir(old)) await fs.unlink(`${old}/${f}`);
      await fs.rmdir(old);
    }
    pruned = true;
  }
  return new Set(await fs.readdir(dir()));
}

async function inBatches(names, work) {
  for (let i = 0; i < names.length; i += BATCH) await Promise.all(names.slice(i, i + BATCH).map(work));
}

// Those of these icons (groups' saved keys) not drawable yet.
const wanting = (keys) => (whole ? [] : [...new Set(keys.map(iconName))].filter((n) => n && !known.has(n) && isIcon(n)));
export const iconsWanted = (keys) => wanting(keys).length > 0;

// These icons unpacked where they aren't: whether any became drawable.
export async function ensureIcons(keys) {
  const names = wanting(keys);
  if (!names.length) return false;
  const there = await prepare();
  await inBatches(names, async (n) => {
    if (!there.has(`${n}.svg`)) await fs.writeFile(file(n), iconSvg(n));
    known.add(n);
  });
  return true;
}

// Every icon unpacked, for a picker: whether that changed what's drawable.
export async function unpackAll() {
  if (whole) return false;
  if (!(await prepare()).has(ALL)) {
    await inBatches(iconNames(), (n) => fs.writeFile(file(n), iconSvg(n)));
    await fs.writeFile(`${dir()}/${ALL}`, `${ICONS_VERSION}\n`);
  }
  whole = true;
  return true;
}
