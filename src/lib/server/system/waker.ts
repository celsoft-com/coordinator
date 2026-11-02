/** Wake-Ups: one short line typed into each idle wired Session with unread Messages, through Herdr, which refuses while a Dialog is open. */

import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { isLive, sessionAddress } from '../model';
import type { Config } from './config';

const EVERY_MS = 3000;
const LOG = get('waker');
const AT_REST = new Set(['idle', 'done']);

export class Waker {
	private woken = new Map<string, number>();

	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly config: Config
	) {}

	async step(): Promise<string[]> {
		const retry = this.config.current().wake_retry_seconds * 1000;
		const woken: string[] = [];
		for (const s of this.bus.sessions()) {
			const lane = sessionAddress(s);
			if (!(isLive(s) && lane && s.pane && AT_REST.has(s.state))) continue;
			const pending = this.bus.pending(lane);
			if (!pending.length || Date.now() - (this.woken.get(lane) ?? 0) < retry) continue;
			const senders = [...new Set(pending.map((m) => m.from))].sort().join(', ');
			if (await this.herdr.wake(s.pane, `BUS: ${pending.length} new from ${senders}. Read them with the bus send tool, type read.`)) {
				this.woken.set(lane, Date.now());
				woken.push(lane);
			}
		}
		return woken;
	}

	/** The lane's agent read its Messages, so the next one wakes it at once. */
	read(laneAddress: string): void {
		this.woken.delete(laneAddress);
	}

	async run(stop: () => boolean): Promise<void> {
		while (!stop()) {
			try {
				await this.step();
			} catch (e) {
				LOG.exception(e, 'a Wake-Up pass failed');
			}
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}
}
