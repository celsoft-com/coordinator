<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import MessageLine from './MessageLine.svelte';
	import Panel from './Panel.svelte';

	/** The overview: Messages to you, then every Message on the bus, newest first. */
	const page = usePage();
	const inbox = $derived(page.st!.inbox.slice(-20).reverse());
	const log = $derived(page.st!.messages.slice(-100).reverse());
</script>

<div class="content-stack">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Overview</h1>
			<p class="body-sm sub">Messages to you, then everything on the bus.</p>
		</div>
	</div>
	<Panel title="For you">
		<div id="inbox" class="rows">
			{#each inbox as m (m.id)}<MessageLine {m} />{:else}<p class="empty">Nothing for you.</p>{/each}
		</div>
	</Panel>
	<Panel title="All messages">
		<div id="log" class="rows">
			{#each log as m (m.id)}<MessageLine {m} />{:else}<p class="empty">No messages yet.</p>{/each}
		</div>
	</Panel>
</div>
