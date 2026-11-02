<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';

	let { session }: { session: SessionView } = $props();
	const state = $derived(stateOf(session));
</script>

<span class="dot s-{state}" data-test="dot" data-state={state} title={state} role="img" aria-label={state}></span>
