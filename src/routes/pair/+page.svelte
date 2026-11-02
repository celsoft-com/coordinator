<script lang="ts">
	import CodeInput from '#lib/components/CodeInput.svelte';
	import { Check } from 'lucide-svelte';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let code = $state('');
	let error = $state('');
	let sending = $state(false);
	// Pairing posts from script, so the button waits for it: a click before then would submit the form natively.
	let ready = $state(false);
	onMount(() => (ready = true));

	async function pair(e?: SubmitEvent) {
		e?.preventDefault();
		if (code.length < 8 || sending) return;
		sending = true;
		const r = await fetch('pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
		sending = false;
		if (r.ok) location.href = './';
		else {
			error = "That code didn't work. Run mise run pair for a new one.";
			code = '';
		}
	}
</script>

<svelte:head><title>{data.title}</title></svelte:head>

<main class="auth">
	<form class="auth-card" onsubmit={pair}>
		<div class="content-stack" style="gap: var(--space-2)">
			<h1 class="display">Pair this browser</h1>
			<p class="body-sm sub">Run <code class="mono-sm">mise run pair</code> on the Mac running {data.title}, then type the code it prints.</p>
		</div>
		<CodeInput length={8} group={4} label="Pairing code" hint="Letters and numbers. Case doesn't matter." error={error || undefined}
			bind:value={code} disabled={!ready} autofocus={ready} oncomplete={() => pair()} />
		<button class="sd-btn sd-btn-primary sd-btn-block" disabled={!ready || code.length < 8 || sending}><Check class="sd-icon" size={16} strokeWidth={2} />Pair browser</button>
	</form>
</main>
