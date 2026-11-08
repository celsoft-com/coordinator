/** The page's state and actions: the polled bus view, the location hash it routes on, and posting the user's actions. */

import { getContext, setContext } from 'svelte';
import { hashOf, type PageState } from './view';

const KEY = Symbol('page');

export type DialogKind = 'send' | 'start' | 'issue' | 'comment' | 'close' | 'cleanup' | 'track' | 'pass' | 'repo' | 'forget-repo' | 'block' | 'follower' | 'issue-follower' | 'part' | 'part-edit' | 'respond' | 'login' | 'org-login' | 'action';
const POLL_MS = 2000;

export class Page {
	st = $state<PageState | null>(null);
	hash = $state('');
	note = $state('');
	navOpen = $state(false);
	/** Whether the last poll reached the server. */
	live = $state(false);
	/** Why Herdr did not switch to the pane the user asked for, shown in a warning dialog until they close it. */
	switchWarning = $state('');
	/** The dialog asked for, and what it is for: a slot, a Session, or an issue. n changes on every ask, so asking again reopens it;
	 *  shown is called once it is open, or once it cannot be. */
	dialog = $state<{ kind: DialogKind; arg: string; n: number; shown: () => void } | null>(null);
	private last = '';
	private asked = 0;
	/** The held work the note is about, cleared with the note once the throttle no longer holds it. */
	private heldNote: { id: number; text: string } | null = null;

	/** Ask for a dialog; resolves once it is open, so a button that opens one that reads first, such as Clean up, waits on it. */
	open(kind: DialogKind, arg = ''): Promise<void> {
		return new Promise((shown) => (this.dialog = { kind, arg, n: ++this.asked, shown }));
	}

	constructor(readonly csrf: string) {}

	get selected(): string {
		return hashOf(this.hash, 's');
	}

	get selectedIssue(): string {
		return hashOf(this.hash, 'i');
	}

	get selectedRepo(): string {
		return hashOf(this.hash, 'r').split('~')[0];
	}

	/** The Change Summary opened on the repo's page, from a slot's link to its landing; 0 when none. */
	get selectedChange(): number {
		return Number(hashOf(this.hash, 'r').split('~')[1] ?? 0) || 0;
	}

	/** The repo whose Settings view is open. */
	get selectedRepoSettings(): string {
		return hashOf(this.hash, 'rs');
	}

	/** The repo whose Secrets view is open. */
	get selectedRepoSecrets(): string {
		return hashOf(this.hash, 'rk');
	}

	/** The slot whose Secrets view is open. */
	get selectedSlotSecrets(): string {
		return hashOf(this.hash, 'ss');
	}

	/** The profile, skill group, or instruction open in its editor, as kind:name. */
	/** The document open in the Documents view. */
	get selectedDoc(): string {
		return hashOf(this.hash, 'd');
	}

	get selectedPart(): string {
		return hashOf(this.hash, 'sk');
	}

	go(hash: string): void {
		location.hash = hash;
	}

	async poll(): Promise<void> {
		try {
			const r = await fetch('state.json', { cache: 'no-store' });
			if (r.status === 401) {
				location.href = 'pair';
				return;
			}
			const text = await r.text();
			this.live = r.ok;
			if (text !== this.last) {
				this.last = text;
				this.st = JSON.parse(text);
			}
			this.dropHeldNote();
		} catch {
			this.live = false;
			// The next poll tries again.
		}
	}

	/** Say a start is held, until the throttle runs it or another note replaces this one. */
	held(id: number, text: string): void {
		this.note = text;
		this.heldNote = { id, text };
		this.dropHeldNote();
	}

	private dropHeldNote(): void {
		const h = this.heldNote;
		if (!h || !this.st) return;
		if (this.note !== h.text) this.heldNote = null;
		else if (!this.st.throttle.held.some((x) => x.id === h.id)) {
			this.note = '';
			this.heldNote = null;
		}
	}

	start(): () => void {
		const onHash = () => (this.hash = location.hash);
		onHash();
		window.addEventListener('hashchange', onHash);
		void this.poll();
		const timer = setInterval(() => void this.poll(), POLL_MS);
		return () => {
			clearInterval(timer);
			window.removeEventListener('hashchange', onHash);
		};
	}

	async post(path: string, body: unknown): Promise<Record<string, any>> {
		const r = await fetch(path, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-CSRF': this.csrf },
			body: JSON.stringify(body)
		});
		return r.json();
	}

	/** Switch Herdr to the Session's pane; the page shows the Session either way, and a warning says why when Herdr did not switch.
	 *  An ended one opens Clean up instead, the first time only. */
	async focus(session: string): Promise<void> {
		const out = await this.post('focus', { session }).catch(() => ({ error: 'the server did not answer' }));
		this.switchWarning = out.error || '';
		if (out.cleanup) await this.open('cleanup', session);
	}

	/** Open a shell on the repo's checkout in Herdr and switch to it; the note under the header says why when Herdr refuses. */
	async terminal(repo: string): Promise<void> {
		const out = await this.post('terminal', { repo }).catch(() => ({ error: 'the server did not answer' }));
		this.note = out.error || '';
	}

	/** Send a Message as user; the note under the header says why when it is refused. */
	async act(body: { type: string; body: Record<string, unknown> }): Promise<Record<string, any>> {
		const out = await this.post('act', body);
		this.note = out.error || '';
		await this.poll();
		return out;
	}
}

export function providePage(page: Page): Page {
	return setContext(KEY, page);
}

export function usePage(): Page {
	return getContext<Page>(KEY);
}
