<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';

	/** The state dot beside a slot in the sidebar, as Herdr shows it; its word is in the title and the label. */
	let { session }: { session: SessionView } = $props();
	const state = $derived(session.ask ? 'waiting' : session.quiet ? 'quiet' : stateOf(session));
</script>

<span class="state-dot s-{state}" data-test="dot" data-state={state} title={state} role="img" aria-label={state}></span>
