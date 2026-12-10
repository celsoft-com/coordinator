// A line diff of two texts: what a diff view draws, removed, added and unchanged lines with their numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lineDiff } from "../mods/coordinator/diff.js";

const short = (lines) => lines.map((l) => `${{ same: " ", removed: "-", added: "+" }[l.kind]}${l.old ?? "."}:${l.new ?? "."} ${l.text}`);

test("unchanged lines keep both numbers; a changed line is removed then added; lines only in one are removed or added", () => {
  assert.deepEqual(short(lineDiff("a\nb\nc\nd\ne\n", "a\nB\nc\ne\nf\n")), [
    " 1:1 a",
    "-2:. b",
    "+.:2 B",
    " 3:3 c",
    "-4:. d",
    " 5:4 e",
    "+.:5 f",
  ]);
});

test("the same text is all unchanged, an empty side all added or removed", () => {
  assert.deepEqual(short(lineDiff("x\ny", "x\ny\n")), [" 1:1 x", " 2:2 y"]);
  assert.deepEqual(short(lineDiff("", "x\ny\n")), ["+.:1 x", "+.:2 y"]);
  assert.deepEqual(short(lineDiff("x\n", "")), ["-1:. x"]);
});

test("a block moved keeps the longest run in common and shows the rest moved", () => {
  const lines = lineDiff("1\n2\n3\n4\n5\n", "4\n5\n1\n2\n3\n");
  assert.equal(lines.filter((l) => l.kind === "same").length, 3);
  assert.deepEqual(lines.filter((l) => l.kind !== "same").map((l) => l.kind + l.text), ["added4", "added5", "removed4", "removed5"]);
});
