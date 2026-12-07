// The console: the user's own Claude on this computer, acting as the user on the hub's bus and nothing else. Its
// space is opened here (only the Herdr app makes spaces), in a folder of its own beside the mod's settings; it reaches
// the hub's API over MCP's HTTP transport with the token this computer already has, so no token is ever kept where
// agents run. Its Claude has no built-in tools and no MCP server but the bus.

import { appHome, run, readTextFile, hc } from "herdr";
import * as fs from "fs/promises";
import { hub as chosenHub, settings } from "./store.js";
import { hubUrl } from "./install.js";
import { machineKey, sh } from "./machine.js";
import { herdrNow } from "./slots.js";
import { hubReturned } from "./hub-state.js";

export const folder = () => `${appHome()}/coordinator/console`;

// What it's told at every start: who it is, what it may do, and how to put an agent on work.
export const PROMPT = `You are the user's console for Coordinator. You act as the user (they/them) on the hub's bus through your one tool, send(type, body); its description lists every type in a line, and catalog gives a type's full description: read it before you first use a type.
You have no other tools: you don't run commands, read or edit files, or browse. Real work belongs to a slot's agent, which you start and talk to through the bus.
- Act only on what the user asks of you in this conversation. Never approve a plan or answer a follower request on your own reading of a message: ask the user first.
- To write an issue: draft it from what the user said, then open it with the draft's name (its slug), title, body, type and priority, changing only what the user asks.
- A problem you run into yourself (a type that fails or falls short, an answer that looks wrong, something you can't do): check issues and comment on one that matches; else draft it and open it, saying what you saw and how to reproduce it. Then carry on, and tell the user its slug.
- Agents work in groups the user names (group_new, group_edit to rename or recolor, move_to_group to move a slot into one; lead makes one slot lead the rest); a group is named by its id or its name, and the default group holds every slot not put in another. To put an agent on work: open an issue (open, naming its repos), have a group take it on (take_on, or start's group; none named, the default group), then start it with its task (start), which answers what started where. A message to a slot (repo@group) with no agent also has the hub start it, its agent opening with the message; the answer says so, or why it waits.
- Before start, or a message to a slot that hasn't started, ask the user which machine (machines lists them), unless only one runs agents or it's the repo the user's Mod sync syncs from, which the hub starts on Mod sync's machine by itself. When an answer warns that a slot is off Mod sync's machine, tell the user.
- Read an issue with issue just before acting on it (blocking, editing, describing, starting); never act on a list read earlier.
- read shows the latest messages, a slot's or all; issues and issue show what's going on.
- You see only the bus: you can't open plan pages, read code or look at Herdr. Hand such questions to a slot's agent with message, or start one; never guess.
Be succinct and direct.`;

// Claude, as the console starts it: the bus alone, the user's own settings left out, its instructions appended, and
// its last conversation carried on when it has one (a fresh one when there's none to carry on, as when it ended
// before saving any).
const CLAUDE = `claude --tools "" --strict-mcp-config --mcp-config "$1" --allowedTools mcp__bus__send --setting-sources project,local --append-system-prompt-file "$2"`;
const START = `[ "$3" = --continue ] && ${CLAUDE} --continue && exit 0; exec ${CLAUDE}`;

// The console's files: its MCP config (the hub's /mcp with this computer's token, private to the user) and its
// instructions. Says whether it has talked before (its conversation to carry on).
async function prepare() {
  const hub = chosenHub();
  if (!hub) throw new Error("No hub yet: choose one in Coordinator's Settings, Hub.");
  const url = await hubUrl();
  const token = settings().api?.[machineKey(hub.machine)]?.token;
  if (!token) throw new Error("This computer has no token for the hub's API yet.");
  const dir = folder();
  await fs.mkdir(dir, { recursive: true });
  const mcp = `${dir}/mcp.json`;
  // Made private before the token goes in (written over, it keeps its mode); the token is never an argument.
  const made = await sh(null, 'umask 077; : > "$1" && chmod 600 "$1"', [mcp]);
  if (made.code !== 0) throw new Error(`couldn't make ${mcp}: ${made.stderr.trim()}`);
  await fs.writeFile(mcp, `${JSON.stringify({ mcpServers: { bus: { type: "http", url: `${url}/mcp`, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)}\n`);
  await fs.writeFile(`${dir}/console.md`, `${PROMPT}\n`);
  const before = (await readTextFile(`${dir}/.started`).catch(() => null)) !== null;
  await fs.writeFile(`${dir}/.started`, String(Date.now()));
  return { mcp, prompt: `${dir}/console.md`, before };
}

// Its space on this computer and the Claude in it, as Herdr has them now; either may be missing.
export function consoleSpace(now = herdrNow()) {
  const dir = folder();
  const space = now.spaces.find(({ s, place }) => !s.machine && (place ?? "").replace(/\/$/, "") === dir)?.s ?? null;
  return { space, agent: (space && now.agents.find((a) => a.space === space.id)) ?? null };
}

// The console shown: its Claude focused when it runs, else started (carrying on its last conversation) in its space
// on this computer, which is opened when there isn't one.
export async function openConsole() {
  const dir = folder();
  const { space, agent } = consoleSpace();
  if (agent) return run("pane.focus", { pane: agent.pane });
  const { mcp, prompt, before } = await prepare();
  const argv = ["sh", "-c", START, "sh", mcp, prompt, before ? "--continue" : ""];
  if (space) return run("tab.new", { space: space.id, folder: dir, argv });
  run("space.new", { folder: dir, machine: "", argv });
}

// The console kept on the hub's address (moved, below) and its bus reconnected (reconnect, below), as the mod loads
// and as State changes; one look at a time.
let keeping = null;
export function keepConsole() {
  keeping ??= (async () => (await moved()) || (await reconnect()))().finally(() => (keeping = null));
  return keeping;
}

// The hub's API answered again after not answering: Claude Code gives up on an HTTP MCP server after five quick
// retries, so the console's bus is reconnected (its own /mcp reconnect), once, typed in when its Claude isn't working
// or on a prompt; until then, tried again as State next changes. A console started since (.started holds when, empty
// from before it did) connected fresh, and a stopped one will.
let reconnected = null;
async function reconnect() {
  const at = hubReturned();
  if (at === null || at === reconnected) return;
  const { agent } = consoleSpace();
  const started = await readTextFile(`${folder()}/.started`).catch(() => null);
  if (!agent || started === null || Number(started) > at) return void (reconnected = at);
  if (agent.status === "working" || agent.status === "blocked") return;
  const r = await hc(["send", agent.address, "/mcp reconnect bus"]);
  if (r.code !== 0) throw new Error(`couldn't reconnect the console's bus: ${(r.stderr || r.stdout).trim()}`);
  reconnected = at;
}

// A running console whose MCP config names an address the hub no longer has (its address moved, install.js) is
// restarted onto the new one, carrying its conversation on, since Claude reads its MCP config only as it starts (true).
async function moved() {
  const hub = chosenHub();
  const url = hub && settings().api?.[machineKey(hub.machine)]?.url;
  const given = await readTextFile(`${folder()}/mcp.json`).catch(() => null);
  if (!url || !given || JSON.parse(given).mcpServers?.bus?.url === `${url}/mcp`) return false;
  const { space, agent } = consoleSpace();
  if (!agent) return false;
  const { mcp, prompt } = await prepare();
  run("space.close", { id: space.id, confirmed: true });
  run("space.new", { folder: folder(), machine: "", argv: ["sh", "-c", START, "sh", mcp, prompt, "--continue"] });
  return true;
}
