<script lang="ts">
	import mark from '/static/favicon.svg?inline';
	import DocDetail from '#lib/components/DocDetail.svelte';
	import { Page, providePage } from '#lib/page.svelte.ts';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	/** A document in a tab of its own: the same live header and frame the Web Page shows, without the sidebar. The base element puts
	 * the page's own requests and links at its root, so state.json, act, and an issue's link reach the Web Page. */
	let { data }: PageProps = $props();
	// svelte-ignore state_referenced_locally
	const page = providePage(new Page(data.csrf));
	const found = $derived.by(() => {
		for (const i of page.st?.issues ?? []) for (const d of i.docs) if (d.address === data.address) return { i, d };
		return undefined;
	});

	onMount(() => page.start());
</script>

<svelte:head>
	<base href="../../../../" />
	<title>{found?.d.title ?? data.address}</title>
</svelte:head>

<div class="doc-shell" data-sveltekit-reload>
	<div class="sd-side-brand"><img class="brand-mark" src={mark} alt="" /><a class="sd-side-name" href="./">{data.title}</a></div>
	{#if found}<DocDetail i={found.i} d={found.d} standalone />{:else if page.st}<p class="body-sm sub">No document {data.address}.</p>{/if}
	{#if page.note}<div id="note" role="status">{page.note}</div>{/if}
</div>
