/** Keeping Herdr laid out like the page: each agent's workspace nested under its repo's and named for its track, its tab
 * named for its repo, and the console's named for the console, put back whenever anything changes them. Herdr's hooks
 * for Claude, through which the system sees every agent, are kept up to date too. Only the system's own panes are touched. */

import type { Bus } from '../bus';
import { repoName, type HerdrService, type Spot } from '../herdr';
import { get } from '../log';
import { CONSOLE, isLive, type Session } from '../model';

const LOG = get('layout');
const EVERY_MS = 10_000;

export class Layout {
	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly checkout: (repo: string) => string
	) {}

	/** Where each live Session's pane belongs, by what the page calls it. */
	spots(): Spot[] {
		return this.bus.sessions().filter((s) => isLive(s) && s.pane).map((s) => this.spot(s));
	}

	private spot(s: Session): Spot {
		if (s.type === CONSOLE || !s.repo || !s.cwd) return { pane: s.pane!, space: s.track, tab: s.track };
		return { pane: s.pane!, space: s.track, tab: repoName(s.repo), nest: { checkout: this.checkout(s.repo), path: s.cwd } };
	}

	async align(): Promise<void> {
		await this.herdr.align(this.spots());
	}

	async run(stop: () => boolean): Promise<void> {
		try {
			if (await this.herdr.integrate('claude')) LOG.warning("installed Herdr's current hooks for Claude");
		} catch (e) {
			LOG.warning("checking Herdr's hooks for Claude: %s", (e as Error).message);
		}
		while (!stop()) {
			try {
				await this.align();
			} catch (e) {
				LOG.warning('laying out Herdr: %s; trying again', (e as Error).message);
			}
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}
}
