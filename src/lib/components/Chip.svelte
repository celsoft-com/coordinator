<script lang="ts">
	import { stateOf, type SessionView } from '#lib/view.ts';

	let { session }: { session: SessionView } = $props();
	const state = $derived(stateOf(session));
</script>

<span class="chip s-{state}" data-test="chip">{state}</span>
