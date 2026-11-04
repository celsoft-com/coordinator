/** The throttle: acts on each resources sample. Past the soft limit it holds new work and closes idle agents, longest idle
 * first, holding a bring-up for each whose work has not landed; past the hard limit it also asks working agents to pause, biggest first, and closes them once they say so or
 * after a deadline; below it again, it brings them back one a minute; once all is clear, it runs the held work in order.
 * Leaders go after every other agent, and the user's own agents last. One action at a time, paced, since memory frees slowly. Its state lives on the bus. */

import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { BUS, isLive, now, Refused, USER, slotOf, unfinishedFollowers, type Held, type Session, type ThrottleLevel } from '../model';
import { agentMemory } from '../resources';
import type { Settings } from '../settings';
import { LANDED } from '../stages';
import { highLoad, lower, lowDisk, memoryLevel, memoryReading, percentOf, Steady } from '../throttle';
import type { HeldView, Notice, Resources, ThrottleView } from '../../view';
import type { Config } from './config';
import type { Launcher } from './launcher';
import type { Slots } from './slots';

const LOG = get('throttle');
export const PACE_MS = 30_000;
export const RESUME_MS = 60_000;
export const ASK_MS = 3 * 60_000;
const AT_REST = new Set(['idle', 'done']);

export const PAUSE_TEXT =
	'Resources are critical, so the throttle is pausing you. Stop at a safe point now: commit your work or write down where ' +
	'you are, then send type paused. You will be brought back, in this conversation, once memory recovers.';

/** Runs a piece of held work: Messaging's, set when the system is wired. */
export type Release = (item: Held) => Promise<void>;

const gb = (n: number) => `${n.toFixed(1)} GB`;
const isUsers = (s: Session) => s.parent === USER;
const seanLast = (a: Session, b: Session) => Number(isUsers(a)) - Number(isUsers(b));

export class Throttle {
	release: Release = async () => {};
	/** The latest sample, which the banner and the holds read. */
	latest: Resources | null = null;
	private steady: Steady;
	private acting = false;
	private lastAction = 0;
	private lastResume = 0;
	/** An agent closed itself as paused since the last step, so the pace starts again from that step. */
	private pauseClosed = false;

	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly config: Config,
		readonly launcher: Launcher,
		readonly slots: Slots,
		readonly memory: (ids: string[]) => Promise<Map<string, number>> = (ids) => agentMemory(ids)
	) {
		this.steady = new Steady(bus.throttle().level);
	}

	private get settings(): Settings {
		return this.config.current();
	}

	/** Why new work is held now, or null when it runs. */
	holding(): string | null {
		const s = this.settings;
		if (!s.throttle) return null;
		if (this.bus.throttle().level !== 'ok') return 'memory is short';
		if (this.latest && lowDisk(this.latest, s)) return 'the disk is nearly full';
		if (this.latest && highLoad(this.latest, s)) return 'the load is high';
		return null;
	}

	/** Queue new work until resources recover; a slot already waiting to come back up is queued once. */
	hold(kind: Held['kind'], sender: string, body: Record<string, unknown>): Held {
		const waiting = this.bus.throttle().held.find((h) => kind === 'bring_up' && h.kind === kind && h.body.to === body.to);
		if (waiting) return waiting;
		const t = this.bus.changeThrottle((t) => {
			t.held.push({ id: t.next_held, kind, sender, body, at: now() });
			t.next_held += 1;
		});
		return t.held[t.held.length - 1];
	}

	/** Take held work out of the queue to run now, as the user's Start now does; null when it is no longer held. */
	take(id: number): Held | null {
		const item = this.bus.throttle().held.find((h) => h.id === id) ?? null;
		if (item) this.bus.changeThrottle((t) => (t.held = t.held.filter((h) => h.id !== id)));
		return item;
	}

	/** Take in a sample: the level, anything new to tell the user, then the next action unless one is under way. */
	async step(r: Resources, at = Date.now()): Promise<void> {
		this.latest = r;
		const s = this.settings;
		const sampled = memoryLevel(r, s);
		const level = this.steady.next(sampled, at);
		if (level !== this.bus.throttle().level) {
			LOG.info('level %s: %s', level, memoryReading(r, s));
			this.bus.changeThrottle((t) => (t.level = level));
		}
		this.tell(r, s, level);
		if (this.acting) return;
		// Off, the throttle only undoes what it did: held work runs and paused agents come back.
		if (!s.throttle && this.bus.throttle().pausing) this.bus.changeThrottle((t) => (t.pausing = null));
		this.acting = true;
		try {
			await this.act(s.throttle ? lower(level, sampled) : 'ok', s.throttle ? sampled : 'ok', at);
		} catch (e) {
			LOG.exception(e, 'a throttle action failed');
		} finally {
			this.acting = false;
		}
	}

	/** At most one action, at the lower of the steady level and this sample: closing and pausing need this sample past its
	 * mark too, so the minute the level waits to fall after a dip closes nothing. Easing off waits for this sample too, so
	 * one bad sample never brings an agent back or starts held work. */
	private async act(level: ThrottleLevel, sampled: ThrottleLevel, at: number): Promise<void> {
		const pausing = this.bus.throttle().pausing;
		if (pausing) return this.checkPausing(pausing, at);
		if (this.pauseClosed) {
			this.pauseClosed = false;
			this.lastAction = at;
			return;
		}
		if (at - this.lastAction < PACE_MS) return;
		const idle = level === 'ok' ? undefined : this.idle()[0];
		if (idle) return this.acted(at, await this.close(idle));
		if (level === 'hard') {
			const working = await this.biggestWorking();
			if (working) return this.acted(at, await this.ask(working));
			return;
		}
		// Paused agents had work under way, so all of them come back before any held work starts.
		if (sampled === 'hard') return;
		const paused = this.paused()[0];
		if (paused) {
			if (at - this.lastResume < RESUME_MS) return;
			this.lastResume = at;
			return this.acted(at, await this.resume(paused));
		}
		const held = this.bus.throttle().held[0];
		if (held && sampled === 'ok' && !this.holding()) {
			this.take(held.id);
			await this.release(held);
			this.acted(at, `ran held ${this.describe(held)}`);
		}
	}

	private acted(at: number, what: string): void {
		this.lastAction = at;
		LOG.info('%s', what);
		this.bus.changeThrottle((t) => (t.last = what));
	}

	/** Agents at rest with nothing to read, leaders and then the user's only once no other is left, longest at rest first. */
	idle(): Session[] {
		const asked = this.bus.throttle().pausing?.slot;
		const last = this.lastToStop();
		return this.live()
			.filter((s) => AT_REST.has(s.state) && slotOf(s) !== asked && !this.bus.pending(slotOf(s)!).length)
			.sort((a, b) => last(a, b) || (a.idle_since ?? '￿').localeCompare(b.idle_since ?? '￿'));
	}

	/** The working agent to pause first: leaders and then the user's only once no other is left, the most memory first. */
	async biggestWorking(): Promise<Session | null> {
		const working = this.live().filter((s) => s.state === 'working');
		if (!working.length) return null;
		const used = await this.memory(working.map((s) => s.id));
		const last = this.lastToStop();
		return working.sort((a, b) => last(a, b) || (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0))[0];
	}

	/** Orders the agents the throttle stops last: The user's after all others, then leaders, slots with followers not yet landed. */
	private lastToStop(): (a: Session, b: Session) => number {
		const sessions = this.bus.sessions();
		const leads = (s: Session) => Number(unfinishedFollowers(sessions, slotOf(s)!).length > 0);
		return (a, b) => seanLast(a, b) || leads(a) - leads(b);
	}

	/** Slots the throttle paused that are still down, paused longest first. */
	paused(): Session[] {
		return this.bus
			.sessions()
			.filter((s) => s.state === 'paused' && !isLive(s) && !this.bus.liveAt(slotOf(s)!))
			.sort((a, b) => (a.ended ?? '').localeCompare(b.ended ?? ''));
	}

	private live(): Session[] {
		return this.bus.sessions().filter((s) => isLive(s) && slotOf(s) && s.pane);
	}

	private async close(s: Session): Promise<string> {
		const slot = slotOf(s)!;
		const reading = memoryReading(this.latest!, this.settings);
		const unfinished = s.stage !== LANDED;
		const back = unfinished ? ' You are brought back once resources recover.' : '';
		this.bus.record(BUS, slot, 'message', {
			to: slot,
			text: `The throttle closed you at ${now()} while you were idle, because memory was short (${reading}).${back} Carry on with your work.`
		});
		await this.launcher.stop(slot, 'stopped', true);
		// Its work is not done, so it comes back with the held work once resources recover; a landed one waits for a message.
		if (unfinished) this.hold('bring_up', BUS, { to: slot });
		return `closed idle ${slot} (${reading})`;
	}

	private async ask(s: Session): Promise<string> {
		const slot = slotOf(s)!;
		this.bus.record(BUS, slot, 'message', { to: slot, text: PAUSE_TEXT });
		this.bus.changeThrottle((t) => (t.pausing = { slot, session: s.id, asked: now() }));
		await this.herdr.wake(s.pane!, 'BUS: resources are critical. Read your Messages now with the bus send tool, type read.');
		return `asked ${slot} to pause (${memoryReading(this.latest!, this.settings)})`;
	}

	private async checkPausing(p: { slot: string; session: string; asked: string }, at: number): Promise<void> {
		const s = this.bus.find({ id: p.session });
		if (!s || !isLive(s)) {
			this.bus.changeThrottle((t) => (t.pausing = null));
			return;
		}
		if (at - Date.parse(p.asked) < ASK_MS) return;
		await this.launcher.stop(p.slot, 'paused', true);
		this.bus.changeThrottle((t) => (t.pausing = null));
		this.acted(at, `paused ${p.slot}, interrupted after it did not answer in ${ASK_MS / 60_000} minutes`);
	}

	/** The asked agent says it stopped at a safe point: it is closed as paused, to come back once memory recovers. */
	async pausedBy(slot: string): Promise<Record<string, unknown>> {
		const p = this.bus.throttle().pausing;
		if (!p || p.slot !== slot) throw new Refused('the throttle has not asked you to pause');
		await this.launcher.stop(slot, 'paused');
		this.pauseClosed = true;
		this.bus.changeThrottle((t) => {
			t.pausing = null;
			t.last = `paused ${slot}`;
		});
		LOG.info('paused %s', slot);
		return { paused: slot, note: 'you are closed now, and brought back in this conversation once memory recovers' };
	}

	private async resume(s: Session): Promise<string> {
		const slot = slotOf(s)!;
		this.bus.record(BUS, slot, 'message', {
			to: slot,
			text: `The throttle paused you at ${s.ended}; memory has recovered, so carry on where you left off.`
		});
		await this.slots.bringUp(slot);
		return `brought back ${slot}`;
	}

	/** Tell the user once of each condition the throttle cannot fix by closing agents, and again only after it clears. */
	private tell(r: Resources, s: Settings, level: ThrottleLevel): void {
		const found = new Map<string, string>();
		if (s.throttle && lowDisk(r, s)) found.set('disk', `Disk is nearly full (${gb(r.disk.free)} free); new work is held until you free some space.`);
		if (s.throttle && highLoad(r, s)) found.set('load', `Load is ${r.load.now.toFixed(1)} on ${r.load.cores} cores; new work is held until it drops.`);
		if (s.throttle && this.stuck(level))
			found.set('stuck', 'Memory is still short, but the throttle has no agent left to close; other apps are using it.');
		const told = this.bus.throttle().told;
		for (const [kind, text] of found) if (!told.includes(kind)) this.bus.record(BUS, USER, 'message', { to: USER, text });
		const next = [...found.keys()];
		if (next.join() !== told.join()) this.bus.changeThrottle((t) => (t.told = next));
	}

	/** Memory is short and nothing is left that the throttle would close or pause. */
	private stuck(level: ThrottleLevel): boolean {
		if (level === 'ok' || this.bus.throttle().pausing || this.idle().length) return false;
		return level === 'hard' ? !this.live().some((s) => s.state === 'working') : !this.live().length;
	}

	private describe(h: Held): string {
		const b = h.body;
		return h.kind === 'start' ? `start of ${b.type} on ${b.track}${b.repo ? ` in ${b.repo}` : ''}` : `bringing up ${b.to}`;
	}

	/** What the page shows: the banner's notices, the held work, and where the limits fall on the bars. */
	view(): ThrottleView {
		const s = this.settings;
		const t = this.bus.throttle();
		const held: HeldView[] = t.held.map((h) => ({ id: h.id, kind: h.kind, sender: h.sender, what: this.describe(h), at: h.at }));
		const marks: ThrottleView['marks'] = {
			memory: [100 - s.soft_available_percent, 100 - s.hard_available_percent],
			swap: [s.soft_swap_percent, s.hard_swap_percent],
			disk: [100 - s.low_disk_percent]
		};
		return { level: t.level, on: s.throttle, notices: this.latest ? this.notices(this.latest, s) : [], held, marks };
	}

	private notices(r: Resources, s: Settings): Notice[] {
		const t = this.bus.throttle();
		const out: Notice[] = [];
		const crossed = memoryLevel(r, s) !== 'ok' || lowDisk(r, s) || highLoad(r, s);
		if (!s.throttle) {
			if (crossed)
				out.push({ kind: 'off', tone: 'info', title: 'Throttle off', text: 'A limit is crossed, but the throttle is off: nothing is held or closed. Turn it on in Settings.' });
			return out;
		}
		const memory = `pressure ${r.memory.pressure}, ${gb(r.memory.available)} available`;
		const waiting = t.held.length ? `${t.held.length} waiting` : 'none waiting';
		const paused = this.paused().length;
		const last = t.last ? ` Last: ${t.last}.` : '';
		if (t.level === 'hard') {
			const asked = t.pausing
				? ` Waiting on ${t.pausing.slot} to stop at a safe point (${this.left(t.pausing.asked)} left).`
				: '';
			out.push({
				kind: 'hard', tone: 'danger', title: 'Hard limit',
				text: `Memory is nearly out (${memory}). New work is held (${waiting}); idle agents are closed and working agents ` +
					`paused, biggest first.${asked}${paused ? ` ${paused} paused, back once memory recovers.` : ''}${last}`
			});
		} else if (t.level === 'soft') {
			out.push({
				kind: 'soft', tone: 'warning', title: 'Soft limit',
				text: `Memory is getting short (${memory}). New work is held (${waiting}), and idle agents are closed, longest idle first.` +
					`${paused ? ` Bringing paused agents back one a minute: ${paused} left.` : ''}${last}`
			});
		} else if (paused) {
			out.push({ kind: 'recovering', tone: 'info', title: 'Recovering', text: `Memory has recovered. Bringing paused agents back one a minute: ${paused} left.` });
		}
		if (lowDisk(r, s))
			out.push({
				kind: 'disk', tone: 'warning', title: 'Low disk',
				text: `Disk is nearly full (${gb(r.disk.free)} free, ${Math.round(percentOf(r.disk.free, r.disk.total))}%). New work is held ` +
					`(${waiting}); closing agents won't free it, so free some space.`
			});
		if (highLoad(r, s))
			out.push({ kind: 'load', tone: 'warning', title: 'High load', text: `Load is ${r.load.now.toFixed(1)} on ${r.load.cores} cores. New work is held (${waiting}) until it drops.` });
		if (this.stuck(t.level))
			out.push({ kind: 'stuck', tone: 'danger', title: 'Nothing left to close', text: 'Memory is still short, but no agent is left to close; other apps are using it.' });
		return out;
	}

	private left(asked: string): string {
		const ms = Math.max(0, ASK_MS - (Date.now() - Date.parse(asked)));
		return `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
	}
}
