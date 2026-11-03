<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';
	import Badge from '#lib/service-dark/components/Badge.svelte';

	/** A Session's state as a status badge: its word, with a dot in the state's tone. */
	let { session }: { session: SessionView } = $props();
	const state = $derived(stateOf(session));
	const TONES: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { working: 'success', blocked: 'warning', failed: 'danger' };
</script>

{#if session.ask}<span data-test="chip"><Badge tone="warning" dot>waiting on you</Badge></span>{:else if session.quiet}<span data-test="chip"><Badge tone="warning" dot>quiet</Badge></span>{:else}<span data-test="chip"><Badge tone={TONES[state] ?? 'neutral'} dot>{state}</Badge></span>{/if}
