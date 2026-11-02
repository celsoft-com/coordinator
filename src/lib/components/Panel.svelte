<script lang="ts">
	import type { Snippet } from 'svelte';

	/** Service Dark's panel: a heading, an optional description and actions, and its body. */
	let { title, sub, actions, children, ...rest }: { title?: string; sub?: string; actions?: Snippet; children: Snippet; [attr: string]: unknown } = $props();
</script>

<section class="sd-panel" {...rest}>
	{#if title}
		<header class="sd-panel-head">
			<div>
				<h2 class="sd-panel-title">{title}</h2>
				{#if sub}<p class="sd-panel-sub">{sub}</p>{/if}
			</div>
			{#if actions}<div class="actions">{@render actions()}</div>{/if}
		</header>
	{/if}
	{@render children()}
</section>
