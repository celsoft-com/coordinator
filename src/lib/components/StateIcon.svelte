<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';
	import { Activity, Circle, CircleCheck, CircleOff, CirclePause, CircleX, GitMerge, GitPullRequest, Hand, Loader, Moon, ShieldAlert } from '@lucide/svelte';

	/** The icon beside a slot in the sidebar: what the user most needs to know of it, first match wins; its word is in the title and the label. */
	let { session }: { session: SessionView } = $props();
	const ICONS = {
		waiting: { icon: Hand, label: 'waiting on you' },
		landed: { icon: CircleCheck, label: 'landed' },
		blocked: { icon: ShieldAlert, label: 'blocked on a prompt' },
		paused: { icon: CirclePause, label: 'paused' },
		pr_open: { icon: GitPullRequest, label: 'PR open' },
		landing: { icon: GitMerge, label: 'landing' },
		quiet: { icon: Moon, label: 'quiet' },
		working: { icon: Activity, label: 'working' },
		starting: { icon: Loader, label: 'starting' },
		failed: { icon: CircleX, label: 'failed' },
		gone: { icon: CircleOff, label: 'gone' },
		stopped: { icon: CircleOff, label: 'stopped' },
		idle: { icon: Circle, label: 'idle' },
		done: { icon: Circle, label: 'done' },
		unknown: { icon: Circle, label: 'unknown' }
	} as const;
	type Shown = keyof typeof ICONS;
	const state = $derived.by((): Shown => {
		if (session.ask) return 'waiting';
		if (session.stage === 'landed') return 'landed';
		const herdr = stateOf(session);
		if (herdr === 'blocked' || herdr === 'paused') return herdr;
		if (!session.ended && (session.stage === 'pr_open' || session.stage === 'landing')) return session.stage;
		if (session.quiet) return 'quiet';
		return herdr in ICONS ? (herdr as Shown) : 'unknown';
	});
	const label = $derived(session.ask ? `waiting on you: ${session.ask.kind}` : ICONS[state].label);
	const Icon = $derived(ICONS[state].icon);
</script>

<span class="state-icon s-{state}" data-test="state" data-state={state} title={label} role="img" aria-label={label}><Icon size={14} strokeWidth={2} /></span>
