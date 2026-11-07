/** A coordinator's Home: the private .coord folder of one coordinator folder, keeping what you choose (config.toml), what
 * the bus records (state/), and what happened (logs/) apart, with what you make to commit: the Agent Types the folder adds
 * (agents/) and the record files (actions/, profiles/, skill_groups/, handlers/), its own .gitignore keeping the rest out of
 * git. Everything in it is readable and writable by its owner alone, checked and set back at every start. */

import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { GITIGNORE } from './records';

/** What an older state folder held, all now under state/, and its log, now under logs/. */
const STATE_ENTRIES = ['bus.json', 'web', 'agents', 'console'];
const LOG = 'server.log';

export class Home {
	/** root names the coordinator folder when the Home is not its .coord, as a Sandbox's is not. */
	constructor(
		readonly path: string,
		private readonly folder: string | null = null
	) {}

	/** The coordinator folder this Home serves: $COORDINATOR_ROOT. */
	get root(): string {
		return this.folder ?? dirname(this.path);
	}

	get config(): string {
		return join(this.path, 'config.toml');
	}

	get state(): string {
		return join(this.path, 'state');
	}

	get bus(): string {
		return join(this.state, 'bus.json');
	}

	get logs(): string {
		return join(this.path, 'logs');
	}

	/** Agent Types this folder adds or overrides, beside the ones the coordinator ships. */
	get agents(): string {
		return join(this.path, 'agents');
	}

	/** Make the Home ready to serve: its folders made, an older state folder brought in, and every entry made private.
	 * Returns each entry whose permissions were set back, for the log. */
	prepare(legacy: string | null = null): string[] {
		mkdirSync(this.path, { recursive: true, mode: 0o700 });
		for (const dir of [this.state, this.logs, this.agents]) mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.adopt(legacy);
		this.writeGitignore();
		return this.makePrivate(this.path);
	}

	/** The Home's own .gitignore, written whenever it differs, so a Home put under git shows only what the user made. */
	private writeGitignore(): void {
		const path = join(this.path, '.gitignore');
		if (!existsSync(path) || readFileSync(path, 'utf8') !== GITIGNORE) writeFileSync(path, GITIGNORE, { mode: 0o600 });
	}

	/** Bring in a state folder from before Homes: one elsewhere (the clone's tmp/v1) is copied, leaving it whole for the code
	 * that wrote it; one in this Home's own folder (an older Sandbox's) is moved into place. Only ever into an empty state. */
	private adopt(legacy: string | null): void {
		const sources = [legacy, this.path].filter((s): s is string => !!s && existsSync(join(s, 'bus.json')));
		const from = sources[0];
		if (!from || existsSync(this.bus)) return;
		const inPlace = from === this.path;
		const bring = (source: string, target: string) => {
			if (!existsSync(source)) return;
			if (inPlace) renameSync(source, target);
			else cpSync(source, target, { recursive: true });
		};
		for (const name of STATE_ENTRIES) bring(join(from, name), join(this.state, name));
		for (const name of readdirSync(from).filter((n) => n === LOG || n.startsWith(`${LOG}.`))) bring(join(from, name), join(this.logs, name));
	}

	/** Set every folder under path to 700 and every file to 600, returning what was looser. */
	private makePrivate(path: string): string[] {
		const fixed: string[] = [];
		const walk = (p: string) => {
			const stat = lstatSync(p);
			if (stat.isSymbolicLink()) return;
			const want = stat.isDirectory() ? 0o700 : 0o600;
			if ((stat.mode & 0o777) !== want) {
				chmodSync(p, want);
				fixed.push(p);
			}
			if (stat.isDirectory()) for (const name of readdirSync(p)) walk(join(p, name));
		};
		walk(path);
		return fixed;
	}

	toString(): string {
		return `${basename(this.root)}/.coord`;
	}
}
