<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import CodeInput from '#lib/service-dark/components/CodeInput.svelte';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let code = $state('');
	let error = $state('');
	let sending = $state(false);
	/** Each refused code clears the boxes: the kit's CodeInput takes its value once, so a new attempt draws it afresh. */
	let attempt = $state(0);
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
			attempt++;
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
		{#key `${attempt}-${ready}`}
			<CodeInput length={8} group={4} label="Pairing code" hint="Letters and numbers. Case doesn't matter." error={error || undefined}
				bind:value={code} disabled={!ready} autofocus={ready} oncomplete={() => pair()} />
		{/key}
		<Button type="submit" variant="primary" icon="check" block disabled={!ready || code.length < 8 || sending}>Pair browser</Button>
	</form>
</main>
