<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';
	import Badge from './Badge.svelte';

	/** A Session's state as a status badge: its word, with a dot in the state's tone. */
	let { session }: { session: SessionView } = $props();
	const state = $derived(stateOf(session));
	const TONES: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { working: 'success', blocked: 'warning', failed: 'danger' };
</script>

<Badge tone={TONES[state] ?? 'neutral'} dot test="chip">{state}</Badge>
