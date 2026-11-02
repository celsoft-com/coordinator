<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import MessageLine from './MessageLine.svelte';
	import Panel from './Panel.svelte';
	import { when } from '#lib/view.ts';
	import { Play } from 'lucide-svelte';

	/** The overview: Messages to you, then every Message on the bus, newest first. */
	const page = usePage();
	const inbox = $derived(page.st!.inbox.slice(-20).reverse());
	const log = $derived(page.st!.messages.slice(-100).reverse());
	const held = $derived(page.st!.throttle.held);

	/** Run held work now, whatever resources say. */
	async function startNow(id: number) {
		const out = await page.post('throttle-release', { id });
		page.note = out.error || '';
		await page.poll();
	}
</script>

<div class="content-stack">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Overview</h1>
			<p class="body-sm sub">Messages to you, then everything on the bus.</p>
		</div>
	</div>
	{#if held.length}
		<Panel title="Held work" sub="New work the throttle holds until resources recover, oldest first.">
			<div id="held" class="rows">
				{#each held as h (h.id)}
					<div class="row-item" data-held={h.id}>
						<div class="held-what body-sm">{h.what} <span class="sub">· from {h.sender}, {when(h.at)}</span></div>
						<button class="sd-btn sd-btn-secondary sd-btn-sm" data-start-now={h.id} onclick={() => startNow(h.id)}><Play class="sd-icon" size={16} strokeWidth={2} />Start now</button>
					</div>
				{/each}
			</div>
		</Panel>
	{/if}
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
