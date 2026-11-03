<script lang="ts">
	import type { Notice } from '#lib/view.ts';
	import { Info, OctagonAlert, TriangleAlert } from '@lucide/svelte';

	/** What the throttle sees and is doing, one line per condition in force, on every view. */
	let { notices }: { notices: Notice[] } = $props();
	const icons = { info: Info, warning: TriangleAlert, danger: OctagonAlert };
</script>

{#if notices.length}
	<div class="banner" role="status" aria-label="Throttle" data-test="banner">
		{#each notices as n (n.kind)}
			{@const Icon = icons[n.tone]}
			<p class="notice tone-{n.tone} body-sm" data-notice={n.kind}>
				<Icon class="sd-icon" size={16} strokeWidth={2} /><span><b>{n.title}.</b> {n.text}</span>
			</p>
		{/each}
	</div>
{/if}
