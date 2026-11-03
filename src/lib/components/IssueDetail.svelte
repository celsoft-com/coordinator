<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { STATE_BADGE, TYPE_BADGE, when, type IssueView } from '#lib/view.ts';
	import { Bot, CircleCheck, Forward, MessageSquare } from '@lucide/svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import SlotLink from './SlotLink.svelte';
	import MessageLine from './MessageLine.svelte';
	import Panel from './Panel.svelte';
	import PropertyList from './PropertyList.svelte';

	/** One issue: its properties, description, comments, and the Messages about it. */
	let { i }: { i: IssueView } = $props();
	const page = usePage();
	const thread = $derived(page.st!.messages.filter((m) => m.about === i.address).reverse());
	const rows = $derived([
		{ key: 'Issue', value: i.address, mono: true, test: 'issue-address' },
		{ key: 'Held by', show: holder, test: 'holder' },
		{ key: 'Plan', show: plan, test: 'plan' },
		{ key: 'Opened by', value: i.opened_by, mono: true },
		{ key: 'Opened', value: when(i.opened_at) }
	]);
</script>

{#snippet plan()}{#if i.plan}<a href={i.plan.link} target="_blank" rel="noopener" data-plan-link>Open the plan</a>
	<span data-test="plan-state"><Badge tone={i.plan.approved_at ? 'success' : 'warning'}>{i.plan.approved_at ? `approved ${when(i.plan.approved_at)}` : 'not approved yet'}</Badge></span>{:else}none yet{/if}{/snippet}

{#snippet holder()}{#if i.holder}held by <SlotLink slot={i.holder} />{:else}not held{/if}{/snippet}

<div class="content-stack" data-issue-detail={i.address}>
	<div class="page-head">
		<div class="titles">
			<div class="title-row">
				<h1 class="title" data-test="issue-title">{i.title}</h1>
				<span data-test="issue-state"><Badge tone={STATE_BADGE[i.state].tone} dot>{STATE_BADGE[i.state].label}</Badge></span>
				<span data-test="issue-type"><Badge tone={TYPE_BADGE[i.type].tone}>{TYPE_BADGE[i.type].label}</Badge></span>
			</div>
		</div>
		<div class="actions">
			<Button variant="secondary" data-comment={i.address} onclick={() => page.open('comment', i.address)}><MessageSquare class="sd-icon" size={16} strokeWidth={2} />Comment</Button>
			{#if i.state !== 'closed'}
				<Button variant="secondary" data-close-issue={i.address} onclick={() => page.open('close', i.address)}><CircleCheck class="sd-icon" size={16} strokeWidth={2} />Close issue</Button>
				<Button variant="secondary" data-pass-issue={i.address} onclick={() => page.open('pass', i.address)}><Forward class="sd-icon" size={16} strokeWidth={2} />Pass to slot</Button>
				<Button variant="primary" data-track-issue={i.address} onclick={() => page.open('track', i.address)}><Bot class="sd-icon" size={16} strokeWidth={2} />Start track</Button>
			{/if}
		</div>
	</div>
	{#if i.request}<div class="waiting" data-test="request">{i.request.by} asked for it: {i.request.reason}</div>{/if}
	{#if i.state === 'closed'}<Panel title="Closed"><div class="panel-body" data-test="closed">Closed by {i.closed_by}: {i.closing_note}</div></Panel>{/if}
	<div class="grid-2">
		<Panel title="Properties"><PropertyList {rows} /></Panel>
		{#if i.description}<Panel title="Description"><div class="panel-body" data-test="description">{i.description}</div></Panel>{/if}
	</div>
	<Panel title="Comments">
		<div class="rows" id="comments">
			{#each i.comments as c, n (n)}
				<div class="row-item"><div class="row-main"><div class="row-line"><span class="name mono-sm">{c.by}</span><span class="body-sm sub">{when(c.at)}</span></div><div class="body">{c.text}</div></div></div>
			{:else}
				<p class="empty">No comments yet.</p>
			{/each}
		</div>
	</Panel>
	{#if thread.length}
		<Panel title="Messages about it"><div class="rows">{#each thread as m (m.id)}<MessageLine {m} />{/each}</div></Panel>
	{/if}
</div>
