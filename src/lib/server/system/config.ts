/** The server's settings, read from and saved to the bus. */

import type { Bus } from '../bus';
import * as settings from '../settings';
import type { Settings } from '../settings';

export class Config {
	constructor(readonly bus: Bus) {}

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
}
