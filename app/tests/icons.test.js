// Group icons from Lucide's whole library: found by a filter, and unpacked into the app's folder to be drawn, once
// per Lucide version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fake } from "herdr";
import { MOD, scratch } from "./helpers.js";

const { matchIcons, iconNames, iconName, isIcon, iconSvg, ICONS_VERSION } = await import(join(MOD, "shared/icons.js"));

test("the library is Lucide's whole set, and a filter finds icons by name and by the words Lucide tags them with", () => {
  assert.ok(iconNames().length > 2000, `${iconNames().length} icons`);
  assert.deepEqual(matchIcons(""), iconNames(), "no filter: every icon");
  assert.equal(matchIcons("house")[0], "house", "an exact name first");
  assert.deepEqual(matchIcons("flask").slice(0, 3), ["flask-conical", "flask-conical-off", "flask-round"], "names starting with it");
  assert.ok(matchIcons("home").includes("house"), "found by a tag");
  assert.equal(matchIcons("arrow up")[0], "arrow-up", "every word of it, an exact name first");
  assert.ok(!matchIcons("arrow up").includes("arrow-down") && !matchIcons("arrow up").includes("chevron-up"), "never one missing a word");
  assert.deepEqual(matchIcons("zzqqxx"), [], "nothing matches");
  assert.equal(iconName("flask"), "flask-conical", "a key saved before read as the icon it drew");
  assert.equal(iconName("rocket"), "rocket");
  assert.equal(iconName(null), null);
  assert.ok(isIcon("rocket") && !isIcon("unicorn") && !isIcon("../x"));
  assert.match(iconSvg("house"), /^<svg [^>]*stroke-width="1.5"[^>]*><path d="M15 21v-8/);
});

test("icons are unpacked into the app's folder under their Lucide version, once: a group's own as it's drawn, the whole library for a picker, an old version's taken away", async (t) => {
  fake.appHome = scratch(t);
  const old = join(fake.appHome, "coordinator/icons/0.1.0");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "rocket.svg"), "<svg/>");
  const icons = await import(join(MOD, "icons.js"));
  const dir = join(fake.appHome, "coordinator/icons", ICONS_VERSION);
  assert.equal(icons.iconPath("rocket"), "mods/coordinator/group.svg", "the plain people icon until it's unpacked");
  assert.equal(icons.iconPath(null), "mods/coordinator/group.svg");
  assert.ok(icons.iconsWanted(["rocket", "flask", "unicorn"]));
  assert.equal(await icons.ensureIcons(["rocket", "flask", "unicorn"]), true);
  assert.deepEqual(readdirSync(dir).sort(), ["flask-conical.svg", "rocket.svg"], "only the groups' own, a name Lucide hasn't left out");
  assert.equal(readFileSync(join(dir, "rocket.svg"), "utf8"), iconSvg("rocket"));
  assert.ok(!existsSync(old), "an old version's folder gone");
  assert.equal(icons.iconPath("rocket"), `coordinator/icons/${ICONS_VERSION}/rocket.svg`, "drawn from the app's folder");
  assert.equal(icons.iconPath("flask"), `coordinator/icons/${ICONS_VERSION}/flask-conical.svg`);
  assert.ok(!icons.iconsWanted(["rocket", "unicorn"]), "nothing more to do for them");
  assert.equal(await icons.ensureIcons(["rocket"]), false);
  assert.equal(icons.iconPath("house"), "mods/coordinator/group.svg");
  assert.equal(await icons.unpackAll(), true);
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".svg")).length, iconNames().length, "every icon");
  assert.ok(existsSync(join(dir, ".all")));
  assert.equal(icons.iconPath("house"), `coordinator/icons/${ICONS_VERSION}/house.svg`);
  assert.equal(await icons.unpackAll(), false, "once a load");
});
