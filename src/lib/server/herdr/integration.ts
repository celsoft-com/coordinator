/** Herdr's integration with Claude Code: the hooks Herdr installed so it can tell which Claude Session runs in each pane.
 *
 * A Session the bus starts loads no user settings, so it would lose these; the launcher gives each agent the same hooks. */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const defaults = { claudeSettings: join(homedir(), '.claude', 'settings.json') };
const MARK = 'herdr-agent-state';

type Group = { hooks?: { command?: string }[] } & Record<string, unknown>;

/** Every hook handler Herdr installed in Claude's user settings, by event, with its matcher, exactly as installed. */
export function claudeHooks(settings?: string): Record<string, Group[]> {
	let hooks: Record<string, Group[]>;
	try {
		hooks = JSON.parse(readFileSync(settings ?? defaults.claudeSettings, 'utf8')).hooks ?? {};
	} catch {
		return {};
	}
	const found: Record<string, Group[]> = {};
	for (const [event, groups] of Object.entries(hooks)) {
		for (const group of groups) {
			const mine = (group.hooks ?? []).filter((h) => (h.command ?? '').includes(MARK));
			if (mine.length) (found[event] ??= []).push({ ...group, hooks: mine });
		}
	}
	return found;
}
