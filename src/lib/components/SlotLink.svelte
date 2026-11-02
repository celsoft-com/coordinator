<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { sessionHash } from '#lib/view.ts';

	/** A link to a Session by id, or to a slot's Session by the slot; plain text when the page does not show it. */
	let { id = null, slot = null }: { id?: string | null; slot?: string | null } = $props();
	const page = usePage();
	const target = $derived(id ?? (slot ? page.st!.slots[slot] : null) ?? null);
	const s = $derived(target ? page.st!.sessions[target] : null);
</script>

{#if s}<a href={sessionHash(s.id)}>{s.slot || s.track}</a>{:else}{id ?? slot}{/if}
