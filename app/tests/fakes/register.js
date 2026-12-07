// Loaded with node --import: Herdr's own modules (herdr, gpui-kit, gpui-base) resolve to these fakes,
// so the mods' code runs in plain Node under test.
// Every test process, and so everything it starts, runs with a scratch HOME of its own: nothing a test runs can
// reach the real home. The real one is named once, by the first process, so the hub's log refuses it (worker/log.js).
import { register } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.COORD_TEST_REAL_HOME ??= process.env.HOME;
const home = mkdtempSync(join(tmpdir(), "coord-test-process-home-"));
process.env.HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

register("./hooks.js", import.meta.url);
