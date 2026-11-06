/** The server's settings, read from and saved to the bus. */

import fullName from 'fullname';
import { homedir, userInfo } from 'node:os';
import { USER } from '../model';
import { version } from '../paths';
import { resolve } from '../anchors';
import type { Bus } from '../bus';
import * as settings from '../settings';
import type { Settings } from '../settings';

export interface ServerInfo {
	version: string;
	/** The coordinator folder, $COORDINATOR_ROOT; null for a bus with none. */
	root: string | null;
	development: string;
	user: { name: string; address: string };
}

export class Config {
	/** The account's full name once learnName has found it, else its login. */
	private accountName = userInfo().username;

	constructor(readonly bus: Bus) {}

	/** Learn the account's full name, as the server does once at start. */
	async learnName(): Promise<void> {
		this.accountName = (await fullName().catch(() => undefined))?.trim() || this.accountName;
	}

	current(): Settings {
		return settings.load(this.bus.storedSettings());
	}

	change(changes: Record<string, unknown>): Settings {
		const updated = settings.changed(this.current(), changes);
		this.bus.setSettings(Object.fromEntries(Object.keys(changes).map((n) => [n, (updated as unknown as Record<string, unknown>)[n]])));
		return updated;
	}

	developmentPath(): string {
		return settings.developmentPath(this.current());
	}

	/** The user's name for agents: the setting, else the account's full name, else its login. */
	userName(): string {
		return this.current().user_name.trim() || this.accountName;
	}

	/** What this coordinator is, as the server Message Type answers and every agent's brief says. */
	info(): ServerInfo {
		return { version: version(), root: this.bus.root, development: this.developmentPath(), user: { name: this.userName(), address: USER } };
	}

	/** The Agent plugins setting's folders, each resolved from ~ or $COORDINATOR_ROOT. */
	agentPlugins(): string[] {
		const a = { root: this.bus.root, development: this.developmentPath(), home: homedir() };
		return this.current()
			.agent_plugins.split(',')
			.map((p) => p.trim())
			.filter(Boolean)
			.map((p) => resolve(p, a));
	}
}
