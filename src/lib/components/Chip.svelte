<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';
	import Badge from './Badge.svelte';

	/** A Session's state as a status badge: its word, with a dot in the state's tone. */
	let { session }: { session: SessionView } = $props();
	const state = $derived(stateOf(session));
	const TONES: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { working: 'success', blocked: 'warning', failed: 'danger' };
</script>

{#if session.ask}<Badge tone="warning" dot test="chip">waiting on you</Badge>{:else if session.quiet}<Badge tone="warning" dot test="chip">quiet</Badge>{:else}<Badge tone={TONES[state] ?? 'neutral'} dot test="chip">{state}</Badge>{/if}
