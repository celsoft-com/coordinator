<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { when, type IssueView } from '#lib/view.ts';
	import LaneLink from './LaneLink.svelte';
	import MessageLine from './MessageLine.svelte';

	let { i }: { i: IssueView } = $props();
	const page = usePage();
	const thread = $derived(page.st!.messages.filter((m) => m.about === i.address).reverse());
	const chip = $derived(i.state === 'open' ? 'working' : 'gone');
</script>

<div data-issue-detail={i.address}>
	<div class="row">
		<h2 style="margin:8px 0" data-test="issue-title">{i.title}</h2>
		<span class="chip s-{chip}" data-test="issue-state">{i.state}</span>
	</div>
	<div class="mute" data-test="issue-address">{i.address}</div>
	<div class="mute">opened by {i.opened_by} · {when(i.opened_at)}</div>
	<div class="mute" data-test="holder">{#if i.holder}held by <LaneLink lane={i.holder} />{:else}not held{/if}</div>
	{#if i.request}<div class="card" data-test="request">{i.request.by} asked for it: {i.request.reason}</div>{/if}
	{#if i.state === 'closed'}<div class="card" data-test="closed">Closed by {i.closed_by}: {i.closing_note}</div>{/if}
	<div class="row" style="margin:8px 0">
		<button class="quiet" data-comment={i.address} onclick={() => page.open('comment', i.address)}>Comment</button>
		{#if i.state === 'open'}<button class="quiet" data-close-issue={i.address} onclick={() => page.open('close', i.address)}>Close</button>{/if}
	</div>
	{#if i.description}<h2>Description</h2><div class="card" data-test="description">{i.description}</div>{/if}
	<h2>Comments</h2>
	<div class="card" id="comments">
		{#each i.comments as c, n (n)}
			<div class="msg"><span class="name">{c.by}</span> <span class="mute">{when(c.at)}</span><div>{c.text}</div></div>
		{:else}
			<p class="mute">None yet.</p>
		{/each}
	</div>
	{#if thread.length}
		<h2>Messages about it</h2>
		<div class="card">{#each thread as m (m.id)}<MessageLine {m} />{/each}</div>
	{/if}
</div>
