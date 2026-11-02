<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import MessageLine from './MessageLine.svelte';

	const page = usePage();
	const inbox = $derived(page.st!.inbox.slice(-20).reverse());
	const log = $derived(page.st!.messages.slice(-100).reverse());
</script>

<h2>For you</h2>
<div id="inbox">
	{#each inbox as m (m.id)}<MessageLine {m} />{:else}<p class="mute">Nothing for you.</p>{/each}
</div>
<h2>All Messages</h2>
<div id="log" class="card">
	{#each log as m (m.id)}<MessageLine {m} />{:else}<p class="mute">No Messages yet.</p>{/each}
</div>
