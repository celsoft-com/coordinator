// The clipboard's image on the user's own computer: clipboard.js's script run for real by sh, with stand-ins for the
// platform's tools (osascript and sips on macOS, wl-paste on Linux) on its PATH.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOD, scratch } from "./helpers.js";

const { SCRIPT, imageSize } = await import(join(MOD, "clipboard.js"));

// A bin of stand-ins: uname says `os`; osascript writes $CLIP's bytes (or $CLIP_SIZE of them) to the file it's given
// (none when unset); sips
// says the image is $W by $H, logs each resize, and a JPEG conversion writes the file it's told to; wl-paste writes
// $CLIP's bytes.
function tools(home, os) {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  const put = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  put("uname", `echo ${os}`);
  put("osascript", `cat >/dev/null; [ -n "$CLIP$CLIP_SIZE" ] || { echo none; exit 0; }; if [ -n "$CLIP_SIZE" ]; then head -c "$CLIP_SIZE" /dev/zero > "$2"; else printf %s "$CLIP" > "$2"; fi; echo ok`);
  put("sips", `echo "sips $*" >> "${home}/sips.log"
case "$1" in
  -g) echo "  $2: $([ "$2" = pixelWidth ] && echo "$W" || echo "$H")";;
  -s) prev=""; for a; do [ "$prev" = --out ] && out="$a"; prev="$a"; done; printf jpeg > "$out";;
esac`);
  put("wl-paste", `[ -n "$CLIP" ] || exit 1; printf %s "$CLIP"`);
  return bin;
}
const run = (home, bin, env) =>
  execFileSync("sh", ["-c", SCRIPT, "sh", join(home, "app/coordinator/feedback/clip-1")], { env: { PATH: `${bin}:/usr/bin:/bin`, W: "800", H: "600", ...env }, encoding: "utf8" }).trim();

test("on macOS the clipboard's PNG is written with its base64 beside it, fit into 1600 pixels, and none is said so", (t) => {
  const home = scratch(t);
  const bin = tools(home, "Darwin");
  const file = join(home, "app/coordinator/feedback/clip-1.png");
  assert.equal(run(home, bin, { CLIP: "a small png" }), `png ${file}`);
  assert.equal(readFileSync(file, "utf8"), "a small png");
  assert.equal(readFileSync(`${file}.b64`, "utf8"), Buffer.from("a small png").toString("base64"), "on one line");
  assert.doesNotMatch(readFileSync(join(home, "sips.log"), "utf8"), /^sips -Z /m, "a small one is left as it is");
  run(home, bin, { CLIP: "a big png", W: "3200", H: "1800" });
  assert.match(readFileSync(join(home, "sips.log"), "utf8"), /sips -Z 1600 .*clip-1\.png/);
  assert.equal(run(home, bin, {}), "none");
});

test("on macOS a screenshot over 2.5 MB is sent as a JPEG", (t) => {
  const home = scratch(t);
  const bin = tools(home, "Darwin");
  const out = run(home, bin, { CLIP_SIZE: "2600000" });
  const file = join(home, "app/coordinator/feedback/clip-1.jpg");
  assert.equal(out, `jpeg ${file}`);
  assert.equal(readFileSync(`${file}.b64`, "utf8"), Buffer.from("jpeg").toString("base64"));
  assert.ok(!existsSync(join(home, "app/coordinator/feedback/clip-1.png")), "the PNG taken out");
});

test("on Linux wl-paste gives the clipboard's PNG; images left over an hour go", (t) => {
  const home = scratch(t);
  const bin = tools(home, "Linux");
  const folder = join(home, "app/coordinator/feedback");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "clip-old.png"), "old");
  const hours = Date.now() / 1000 - 7200;
  utimesSync(join(folder, "clip-old.png"), hours, hours);
  writeFileSync(join(folder, "clip-new.png"), "new");
  assert.equal(run(home, bin, { CLIP: "linux png" }), `png ${join(folder, "clip-1.png")}`);
  assert.equal(readFileSync(join(folder, "clip-1.png.b64"), "utf8"), Buffer.from("linux png").toString("base64"));
  assert.ok(!existsSync(join(folder, "clip-old.png")) && existsSync(join(folder, "clip-new.png")));
  assert.equal(run(home, bin, {}), "none");
  assert.ok(!existsSync(join(folder, "clip-1.png")), "a failed paste leaves nothing to send");
});

test("an image's size is read from its PNG or JPEG header, past the segments before a JPEG's frame", () => {
  const png = Buffer.alloc(40);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(png);
  png.write("IHDR", 12);
  png.writeUInt32BE(70000, 16);
  png.writeUInt32BE(116, 20);
  assert.deepEqual(imageSize({ type: "png", b64: png.toString("base64") }), { width: 70000, height: 116 });
  // A progressive JPEG (SOF2) after its JFIF and a long EXIF segment, its Huffman tables (DHT, never the frame) first.
  const seg = (marker, body) => Buffer.concat([Buffer.from([0xff, marker]), Buffer.from([(body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.alloc(14)), seg(0xe1, Buffer.alloc(3001, 7)), seg(0xc4, Buffer.alloc(30)),
    seg(0xc2, Buffer.from([8, 0x03, 0x84, 0x06, 0x40, 3])), Buffer.alloc(100)]);
  assert.deepEqual(imageSize({ type: "jpeg", b64: jpeg.toString("base64") }), { width: 1600, height: 900 });
  assert.throws(() => imageSize({ type: "jpeg", b64: Buffer.from("not an image").toString("base64") }), /Couldn't read the image's size/);
});
