// A new issue drafted by Claude from what it's about: its track, title, body, type and priority, written the one way
// both the console and Create issue write issues. Run by Node on the hub, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Refusal } from "../worker/refusal.js";
import { HUB, TYPES, takenTracks } from "../worker/issues.js";
import { trackError, titleError, PRIORITIES, PRIORITY } from "../shared/shared.js";

// How an issue is written: the one definition every draft is given.
export const WRITING = `Write this piece of work as an issue for an issue tracker.
track: its branch name, 2 to 5 lowercase words joined by single dashes, at most 40 characters, distinctive, saying what the work is.
title: one line in sentence case, at most 80 characters.
body: what is wrong or wanted, in the user's own terms, keeping everything they said; then a last line "Tests: " saying how the work is known done.
type, one of:
- bug: something that worked, or should, behaves wrongly.
- feature: something new the user can do or see.
- task: a change to how something works that is neither.
- chore: upkeep the user doesn't see: dependencies, cleanup, tooling, docs.
priority, one of (3 when nothing says otherwise):
- 1 Urgent: something is broken or blocking work now.
- 2 High: hurts daily use, or blocks other issues.
- 3 Medium: wanted, no hurry.
- 4 Low: nice to have.
The user can always change the type or priority.`;

const LEVELS = Object.keys(PRIORITIES).map(Number);
const SCHEMA = { type: "object", properties: { track: { type: "string" }, title: { type: "string" }, body: { type: "string" }, type: { type: "string", enum: TYPES }, priority: { type: "integer", enum: LEVELS } }, required: ["track", "title", "body", "type", "priority"] };

// One bare Claude call (Haiku, no tools, MCP servers, skills or saved session, from an empty folder):
// { track, title, body, type, priority }.
function ask(text, taken) {
  const prompt = [
    WRITING,
    taken.size ? `Taken tracks, never use one: ${[...taken].join(", ")}.` : "",
    `The work:\n${text}`,
  ].filter(Boolean).join("\n");
  const dir = mkdtempSync(join(tmpdir(), "coord-draft-"));
  try {
    const out = execFileSync("claude", ["-p", "--model", "haiku", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--setting-sources", "project", "--output-format", "json", "--json-schema", JSON.stringify(SCHEMA), prompt], { cwd: dir, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(out).structured_output ?? {};
  } catch (e) {
    throw new Refusal(`Claude couldn't draft it: ${(e.stderr || e.message || "").toString().trim().split("\n").pop()}`, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Claude drafts a new issue's track (one no issue or slot here uses), title, body, type and priority from what it's
// about:
// asked again with every taken name when its track is taken or breaks the rule, up to three times, then numbered.
export function draft(text) {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; issues live on a hub, switched on in Coordinator's Settings.", 6);
  if (!text?.trim()) throw new Refusal("Say what it's about first.", 2);
  const taken = takenTracks();
  let d = {};
  for (let i = 0; i < 3; i++) {
    d = ask(text.trim(), taken);
    if (d.track && !trackError(d.track) && !taken.has(d.track)) break;
    if (d.track) taken.add(d.track);
  }
  let track = trackError(d.track ?? "") ? "work" : d.track;
  if (taken.has(track)) {
    const base = track.slice(0, 56);
    let n = 2;
    while (taken.has(`${base}-${n}`)) n++;
    track = `${base}-${n}`;
  }
  const title = titleError(d.title ?? "") ? text.trim().split("\n")[0].slice(0, 120) : d.title.trim();
  const body = d.body?.trim() ? d.body.trim() : text.trim();
  return { track, title, body, type: TYPES.includes(d.type) ? d.type : "task", priority: LEVELS.includes(d.priority) ? d.priority : PRIORITY };
}

