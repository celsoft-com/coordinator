<script lang="ts">
	import type { Notice } from '#lib/view.ts';
	import { Info, OctagonAlert, TriangleAlert } from '@lucide/svelte';

	/** What needs the user's eye on every view, one line per condition in force: the throttle's, and each checkout left behind. */
	let { notices }: { notices: Notice[] } = $props();
	const icons = { info: Info, warning: TriangleAlert, danger: OctagonAlert };
</script>

{#if notices.length}
	<div class="banner" role="status" aria-label="Notices" data-test="banner">
		{#each notices as n (n.key ?? n.kind)}
			{@const Icon = icons[n.tone]}
			<p class="notice tone-{n.tone} body-sm" data-notice={n.kind}>
				<Icon class="sd-icon" size={16} strokeWidth={2} /><span>{#if n.href}<a href={n.href}><b>{n.title}.</b></a>{:else}<b>{n.title}.</b>{/if} {n.text}</span>
			</p>
		{/each}
	</div>
{/if}
