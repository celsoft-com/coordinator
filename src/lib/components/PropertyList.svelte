<script module lang="ts">
	import type { Snippet } from 'svelte';

	/** One property: its key, and its value as text or a snippet; machine strings in mono. */
	export interface Row {
		key: string;
		value?: string | null;
		mono?: boolean;
		test?: string;
		show?: Snippet;
		/** Its value opens this https link in a new tab. */
		href?: string | null;
	}
</script>

<script lang="ts">
	/** Service Dark's PropertyList rows: keys in ink-200, values in ink-100. */
	let { rows }: { rows: Row[] } = $props();
</script>

<dl class="sd-props">
	{#each rows as row (row.key)}
		<div class="sd-prop">
			<dt>{row.key}</dt>
			<dd class:sd-mono={row.mono} title={row.value ?? undefined} data-test={row.test}>{#if row.show}{@render row.show()}{:else if row.href}<a href={row.href} target="_blank" rel="noreferrer">{row.value}</a>{:else}{row.value}{/if}</dd>
			<span></span>
		</div>
	{/each}
</dl>
