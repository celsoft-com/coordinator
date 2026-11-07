/** Keeping every Session on the bus in step with what Herdr shows in its panes. Only Sessions the server started are its
 * concern, found by their Claude session id; a Claude it did not start is never recorded. */

import type { Bus } from '../bus';
import type { HerdrService, Pane } from '../herdr';
import { ageSeconds, isLive, now, slotOf } from '../model';

const START_GRACE_SECONDS = 120;
const AT_REST = new Set(['idle', 'done']);

export class Tracker {
	/** Told when an agent on a slot finishes a turn: Herdr saw it working, and now at rest. */
	turnEnded: (slot: string) => void = () => {};

	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService
	) {}

	sync(panes: Pane[]): void {
		const seen = new Set(panes.filter((p) => p.claudeSession && this.bus.find({ id: p.claudeSession })).map((p) => this.match(p)));
		const open = new Set(panes.map((p) => p.id));
		for (const s of this.bus.sessions()) {
			if (seen.has(s.id) || !isLive(s)) continue;
			if (s.pane && open.has(s.pane)) {
				// Its tab is still open but Herdr sees no Claude in it yet, for example on a screen before Claude's prompt.
				this.bus.updateSession(s.id, { state: 'starting' });
			} else if (!(s.state === 'starting' && ageSeconds(s) < START_GRACE_SECONDS)) {
				this.bus.updateSession(s.id, { state: 'gone', ended: now() });
			}
		}
	}

	/** Bring the Session running in a pane up to date; running again in Herdr means live again, as when one was brought back. */
	private match(p: Pane): string {
		const id = p.claudeSession!;
		const fields: Parameters<Bus['updateSession']>[1] = { pane: p.id, workspace: p.workspace, state: p.state };
		const was = this.bus.session(id);
		if (!isLive(was)) fields.ended = null;
		// When it came to rest, so the throttle closes the longest idle first.
		if (!AT_REST.has(p.state)) fields.idle_since = null;
		else if (!AT_REST.has(was.state) || !was.idle_since) fields.idle_since = now();
		this.bus.updateSession(id, fields);
		const slot = slotOf(was);
		if (slot && was.state === 'working' && AT_REST.has(p.state)) this.turnEnded(slot);
		return id;
	}

	run(stop: () => boolean): Promise<void> {
		return this.herdr.watch((panes) => this.sync(panes), stop);
	}
}
