<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { sessionHash } from '#lib/view.ts';

	/** A link to the Session by id, or to the lane's Session by its address; plain text when the page does not show it. */
	let { id = null, lane = null }: { id?: string | null; lane?: string | null } = $props();
	const page = usePage();
	const target = $derived(id ?? (lane ? page.st!.addresses[lane] : null) ?? null);
	const s = $derived(target ? page.st!.sessions[target] : null);
</script>

{#if s}<a href={sessionHash(s.id)}>{s.address || s.key}</a>{:else}{id ?? lane}{/if}
