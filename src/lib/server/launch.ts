/** Building an agent's launch, its Wiring: its settings, MCP config, and prompt files, and the claude command that runs them.
 * The words it is told are the Brief's ({@link startPrompt}); this module only writes them. */

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentType } from './agentTypes';
import { claudeHooks } from './herdr/integration';
import { startPrompt, type BriefFacts } from './brief';
import { ROOT } from './paths';
import { expandHome } from './settings';
import type { ServerInfo } from './system/config';

// A Session the bus starts loads no user-level settings, skills, or plugins: only the repo it works in, and what its
// launch names, so a server run from a worktree tests that worktree's skills and nothing installed for the user.
const SETTING_SOURCES = 'project,local';
export const PORT_ENTRY = join(ROOT, 'src', 'port', 'main.ts');
// No work is attributed to Claude; user settings blank this for the user's own Sessions, and an agent never loads them.
export const NO_ATTRIBUTION = { commit: '', pr: '', sessionUrl: false };

export interface Launch {
	argv: string[];
	folder: string;
	/** What is typed into the pane: a short line running launch.sh, since macOS cuts a line typed into a starting shell at 1024 bytes. */
	command: string[];
}

/** Everything one launch needs besides its Agent Type: what its Brief is written from, and its Wiring. id is the Session's
 * UUID, which Claude uses as its session id. */
export interface Request extends BriefFacts {
	token: string;
	busUrl: string;
	state: string;
	task: string | null;
	resume?: boolean;
	/** Plugin folders beside its Agent Type's own: the Agent plugins setting's, for an agent on a slot. */
	plugins?: string[];
	/** The User Skills its profiles give it, each by name, folder, and the source it is from; loaded only by an agent on a slot. */
	skills?: { name: string; path: string; group: string }[];
}

/** The plugins an agent's User Skills are loaded as, one per source, each a folder under its own user-skills folder with a
 * manifest named for the source (coordinator for the shipped base and extra) and a link to each skill's folder, so a skill is
 * named source:skill and the same name from two sources is two skills. */
export function userSkillsPlugins(folder: string, skills: { name: string; path: string; group: string }[]): string[] {
	const root = join(folder, 'user-skills');
	rmSync(root, { recursive: true, force: true });
	const scope = (group: string) => (group === 'base' || group === 'extra' ? 'coordinator' : group);
	const scopes = [...new Set(skills.map((k) => scope(k.group)))].sort();
	return scopes.map((name) => {
		const plugin = join(root, name);
		mkdirSync(join(plugin, '.claude-plugin'), { recursive: true, mode: 0o700 });
		mkdirSync(join(plugin, 'skills'), { mode: 0o700 });
		writePrivate(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, description: `The skills from ${name} its profiles give this agent.` }, null, 1));
		for (const skill of skills.filter((k) => scope(k.group) === name)) symlinkSync(skill.path, join(plugin, 'skills', skill.name));
		return plugin;
	});
}

const shellQuote = (s: string) => (/^[A-Za-z0-9_\-./=:@%+,]+$/.test(s) && s ? s : `'${s.replace(/'/g, `'"'"'`)}'`);

/** tsx's loader in this checkout, named by file URL, so the Port runs from any folder the agent works in. */
export const TSX_LOADER = pathToFileURL(join(ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
/** The Port as the package ships it, bundled; a checkout has none and runs its TypeScript. */
export const BUNDLED_PORT = join(ROOT, 'dist', 'port.js');

/** The Port's MCP server entry, run by this Node: the package's bundle, else this checkout's TypeScript through tsx. */
export function portServer(req: Request): Record<string, unknown> {
	return {
		command: process.execPath,
		args: existsSync(BUNDLED_PORT) ? [BUNDLED_PORT] : ['--import', TSX_LOADER, PORT_ENTRY],
		env: { COORD_BUS: req.busUrl, COORD_TOKEN: req.token, COORD_SESSION: req.id }
	};
}

/** A launch file, readable and writable by its owner alone, even one written before files were made private. */
function writePrivate(path: string, text: string): void {
	write(path, text, { mode: 0o600 });
	chmodSync(path, 0o600);
}

/** Write the agent's settings, MCP config, and prompt, and build its claude command. */
export function prepare(kind: AgentType, req: Request): Launch {
	const folder = join(req.state, 'agents', req.id);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const writeFileSync = (path: string, text: string) => writePrivate(path, text);
	const settings = join(folder, 'settings.json');
	// An agent on a slot hears of its Messages from its plugin's hook, which asks the bus as the Port does.
	const bus = req.repo ? { COORD_BUS: req.busUrl, COORD_TOKEN: req.token } : {};
	const env = { ...(kind.settings.env as Record<string, string> | undefined), ...envOf(req.info), ...bus };
	writeFileSync(settings, JSON.stringify(withHooks({ attribution: NO_ATTRIBUTION, ...kind.settings, ...(Object.keys(env).length ? { env } : {}) }, claudeHooks()), null, 1));
	const mcp = join(folder, 'mcp.json');
	writeFileSync(mcp, JSON.stringify({ mcpServers: { bus: portServer(req), ...kind.mcp } }, null, 1));
	const prompt = join(folder, 'prompt.md');
	writeFileSync(prompt, startPrompt(kind, kind.files.map((f) => readFileSync(expandHome(f), 'utf8')), req));
	// Claude's app titles a session by --name and groups sessions by repo, so the track alone names it there.
	const title = req.track;
	// Flags taking a list (MCP configs) come first, and a single-value flag comes last, so the task is never read as one of
	// their values.
	const argv = ['claude', '--mcp-config', mcp, '--strict-mcp-config'];
	if (kind.tools) argv.push('--tools', kind.tools.join(','));
	for (const [flag, value] of [
		['--model', kind.model],
		['--permission-mode', kind.permission_mode],
		['--effort', kind.effort],
		['--setting-sources', SETTING_SOURCES]
	] as const)
		if (value) argv.push(flag, value);
	const user = req.repo && req.skills?.length ? userSkillsPlugins(folder, req.skills) : [];
	for (const plugin of [...kind.plugins.map((p) => join(ROOT, p)), ...user, ...(req.plugins ?? [])]) argv.push('--plugin-dir', plugin);
	argv.push('--settings', settings, '--append-system-prompt-file', prompt, req.resume ? '--resume' : '--session-id', req.id, '--name', title);
	if (req.task && !req.resume) argv.push(req.task);
	writeFileSync(join(folder, 'launch.json'), JSON.stringify(argv, null, 1));
	writeFileSync(join(folder, 'launch.sh'), `exec ${argv.map(shellQuote).join(' ')}\n`);
	return { argv, folder, command: ['sh', join(folder, 'launch.sh')] };
}

/** What the agent's tools see of this coordinator: $COORDINATOR_ROOT and the user's name. */
export function envOf(info: ServerInfo | undefined): Record<string, string> {
	if (!info) return {};
	return { ...(info.root ? { COORDINATOR_ROOT: info.root } : {}), COORDINATOR_USER: info.user.name };
}

/** The Agent Type's settings with Herdr's hooks added beside its own, so Herdr still sees which Session runs in the pane. */
export function withHooks(settings: Record<string, unknown>, hooks: Record<string, unknown[]>): Record<string, unknown> {
	const merged: Record<string, unknown[]> = Object.fromEntries(
		Object.entries((settings.hooks as Record<string, unknown[]>) ?? {}).map(([e, g]) => [e, [...g]])
	);
	for (const [event, groups] of Object.entries(hooks)) (merged[event] ??= []).push(...groups);
	return Object.keys(merged).length ? { ...settings, hooks: merged } : { ...settings };
}
