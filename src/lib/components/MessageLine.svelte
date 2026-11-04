<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash, when, type MessageView } from '#lib/view.ts';
	import Badge from '#lib/service-dark/components/Badge.svelte';

	/** One Message as a row: who to whom in mono, its type and time, and its text. */
	let { m }: { m: MessageView } = $props();
	const page = usePage();
	const pending = $derived(m.to !== page.st!.bus && m.to !== 'user' && !m.delivered);
</script>

<div class="row-item" data-msg={m.id}>
	<div class="row-main">
		<div class="row-line">
			<span class="name mono-sm">{m.from} → {m.to}</span>
			<span class="body-sm sub">{m.type} · {when(m.at)}</span>
			{#if m.about}<a class="mono-sm" href={issueHash(m.about)} data-test="about">{m.about}</a>{/if}
			{#if pending}<Badge tone="info">Not read yet</Badge>{/if}
		</div>
		<div class="body">{m.text}</div>
	</div>
</div>
