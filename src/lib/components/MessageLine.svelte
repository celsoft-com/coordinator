<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash, when, type MessageView } from '#lib/view.ts';

	let { m }: { m: MessageView } = $props();
	const page = usePage();
	const pending = $derived(m.to !== page.st!.bus && m.to !== 'sean' && !m.delivered);
</script>

<div class="msg" data-msg={m.id}>
	<div class="row">
		<span class="name">{m.from} → {m.to}</span>
		<span class="mute"
			>{m.type} · {when(m.at)}{#if m.about}
				· <a href={issueHash(m.about)} data-test="about">{m.about}</a>{/if}{pending ? ' · not read yet' : ''}</span
		>
	</div>
	<div>{m.text}</div>
</div>
