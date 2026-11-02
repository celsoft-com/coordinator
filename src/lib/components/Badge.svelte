<script lang="ts">
	import type { Snippet } from 'svelte';

	/** Service Dark's Badge: a short status or scope label; status always carries its word, never color alone. */
	type Tone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger';
	let { tone = 'neutral', dot = false, test, children }: { tone?: Tone; dot?: boolean; test?: string; children: Snippet } = $props();
</script>

<span class="sd-badge" class:sd-badge-dot={dot} class:sd-badge-accent={tone === 'accent'} class:sd-badge-info={tone === 'info'}
	class:sd-badge-success={tone === 'success'} class:sd-badge-warning={tone === 'warning'} class:sd-badge-danger={tone === 'danger'}
	data-test={test}>{@render children()}</span>
