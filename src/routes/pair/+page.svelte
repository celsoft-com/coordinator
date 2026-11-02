<script lang="ts">
	import type { PageProps } from './$types';

	import { onMount } from 'svelte';

	let { data }: PageProps = $props();
	let code = $state('');
	let error = $state('');
	// Pairing posts from script, so the button waits for it: a click before then would submit the form natively.
	let ready = $state(false);
	onMount(() => (ready = true));

	async function pair(e: SubmitEvent) {
		e.preventDefault();
		const r = await fetch('pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
		if (r.ok) location.href = './';
		else error = (await r.json()).error ?? 'That code did not work.';
	}
</script>

<svelte:head><title>{data.title}</title></svelte:head>

<main>
	<h1>Pair this browser</h1>
	{#if error}<p id="note">{error}</p>{/if}
	<p class="mute">Run <code>mise run pair</code> for a code.</p>
	<form class="card" onsubmit={pair}>
		<input name="code" autocomplete="one-time-code" aria-label="code" required bind:value={code} />
		<button disabled={!ready}>Pair</button>
	</form>
</main>
