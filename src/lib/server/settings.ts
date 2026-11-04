/** The server's properties as one typed schema: each a title, what it does, its type, and its default. The user changes them from the Web Page. */

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Refused } from './model';
import { SETTINGS, type SettingField } from '../schemas/settings';

export function expandHome(path: string): string {
	return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

function hasRepos(value: string): boolean {
	const repos = join(expandHome(value), 'repos');
	return existsSync(repos) && statSync(repos).isDirectory();
}

/** The shared settings, with the development folder also checked on disk for its repos folder. */
export const FIELDS: Record<string, SettingField> = {
	...SETTINGS,
	development_root: {
		...SETTINGS.development_root,
		schema: SETTINGS.development_root.schema.refine((v) => hasRepos(String(v)), { error: (i) => `no repos folder in ${String(i.input)}` })
	}
};

export interface Settings {
	development_root: string;
	user_name: string;
	agent_plugins: string;
	console: boolean;
	wake_retry_seconds: number;
	idle_warning_minutes: number;
	throttle: boolean;
	soft_available_percent: number;
	hard_available_percent: number;
	soft_swap_percent: number;
	hard_swap_percent: number;
	low_disk_percent: number;
	high_load_per_core: number;
}

export function developmentPath(s: Settings): string {
	return expandHome(s.development_root);
}

function defaults(): Settings {
	return Object.fromEntries(Object.entries(FIELDS).map(([name, f]) => [name, f.default])) as unknown as Settings;
}

/** The stored settings over the defaults; a stored value that no longer fits (an old name, a folder gone) is dropped. */
export function load(stored: Record<string, unknown>): Settings {
	const settings = defaults();
	for (const [name, value] of Object.entries(stored)) {
		const field = FIELDS[name];
		if (field && field.schema.safeParse(value).success) (settings as unknown as Record<string, unknown>)[name] = value;
	}
	return settings;
}

export function label(name: string): string {
	return FIELDS[name]?.label ?? name;
}

/** The current settings with the changes, each checked; a refusal names every setting that does not fit and why. */
export function changed(current: Settings, changes: Record<string, unknown>): Settings {
	const errors: string[] = [];
	const updated = { ...current } as unknown as Record<string, unknown>;
	for (const [name, value] of Object.entries(changes)) {
		const field = FIELDS[name];
		if (!field) {
			errors.push(`${name}: not a setting`);
			continue;
		}
		const parsed = field.schema.safeParse(value);
		if (parsed.success) updated[name] = parsed.data;
		else errors.push(`${field.label}: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
	}
	if (errors.length) throw new Refused(errors.join('; '));
	return updated as unknown as Settings;
}

export function describe(settings: Settings): Record<string, unknown>[] {
	return Object.entries(FIELDS).map(([name, f]) => ({
		name,
		label: f.label,
		description: f.description,
		type: f.type,
		default: f.default,
		value: (settings as unknown as Record<string, unknown>)[name]
	}));
}
