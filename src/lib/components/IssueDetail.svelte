<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { actionsFor } from '#lib/schemas/profiles.ts';
	import { ago, blockerBadge, docHash, issueHash, STATE_BADGE, TYPE_BADGE, waitersOf, when, type IssueView } from '#lib/view.ts';
	import { Bot, CircleCheck, Forward, GitFork, Link, MessageSquare, Play } from '@lucide/svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import IconButton from '#lib/service-dark/components/IconButton.svelte';
	import SlotLink from './SlotLink.svelte';
	import MessageLine from './MessageLine.svelte';
	import Panel from './Panel.svelte';
	import PropertyList from './PropertyList.svelte';
	import PlanLine from './PlanLine.svelte';

	/** One issue: its properties, description, comments, and the Messages about it. */
	let { i }: { i: IssueView } = $props();
	const page = usePage();
	/** The actions turned on for its repo that show on the issue view. */
	const issueActions = $derived(i.state === 'closed' || !page.st ? [] : actionsFor(page.st.profiles.profiles, i.repo, 'issue'));
	const thread = $derived(page.st!.messages.filter((m) => m.about === i.address).reverse());
	const waiters = $derived(waitersOf(page.st!.issues, i.address));
	const rows = $derived([
		{ key: 'Issue', value: i.address, mono: true, test: 'issue-address' },
		{ key: 'Held by', show: holder, test: 'holder' },
		{ key: 'Links', show: links, test: 'issue-links' },
		{ key: 'Waits on', show: waits, test: 'waits-on' },
		{ key: 'Waited on by', show: waited, test: 'waited-on-by' },
		{ key: 'Follower repos', show: followers, test: 'follower-repos' },
		{ key: 'Opened by', value: i.opened_by, mono: true },
		{ key: 'Opened', value: when(i.opened_at) }
	]);
</script>

{#snippet waits()}{#each i.blocked_by as b (b)}{@const badge = blockerBadge(page.st!.issues.find((x) => x.address === b))}<div class="row-line" data-blocker={b}><a class="mono" href={issueHash(b)}>{b}</a><Badge tone={badge.tone}>{badge.label}</Badge>{#if i.state !== 'closed'}<IconButton icon="x" label="Stop waiting on {b}" data-unblock={b}
	onclick={() => page.act({ type: 'issue_unblock', body: { issue: i.address, on: b } })} />{/if}</div>{:else}nothing{/each}{/snippet}
{#snippet waited()}{#each waiters as w (w.address)}<div class="row-line" data-waiter={w.address}><a class="mono" href={issueHash(w.address)}>{w.address}</a></div>{:else}nothing{/each}{/snippet}
{#snippet followers()}{#each i.followers as r (r)}<div class="row-line" data-follower-repo={r}><span class="mono">{r}</span>{#if i.state !== 'closed'}<IconButton icon="x" label="Drop {r}" data-drop-follower={r}
	onclick={() => page.act({ type: 'issue_followers', body: { issue: i.address, repos: i.followers.filter((x) => x !== r) } })} />{/if}</div>{:else}none{/each}{/snippet}
{#snippet links()}{#each i.links as l (l.url)}<div class="row-line" data-issue-link={l.url}><a href={l.url} title={l.url} target="_blank" rel="noreferrer">{l.label}</a></div>{:else}none{/each}{/snippet}
{#snippet holder()}{#if i.holder}held by <SlotLink slot={i.holder} />{:else}not held{/if}{/snippet}

<div class="content-stack" data-issue-detail={i.address}>
	<div class="page-head">
		<div class="titles">
			<div class="title-row">
				<h1 class="title" data-test="issue-title">{i.title}</h1>
				<span data-test="issue-state"><Badge tone={STATE_BADGE[i.state].tone} dot>{STATE_BADGE[i.state].label}</Badge></span>
				{#if i.blocked}<span data-test="blocked"><Badge tone="warning">Blocked</Badge></span>{/if}
				<span data-test="issue-type"><Badge tone={TYPE_BADGE[i.type].tone}>{TYPE_BADGE[i.type].label}</Badge></span>
			</div>
		</div>
		<div class="actions">
			{#each issueActions as a (a.profile + a.name)}
				<Button variant="secondary" data-action={a.name} title={a.description} onclick={() => page.open('action', `${a.profile}/${a.name}|${i.address}`)} icon={Play}>{a.label}</Button>
			{/each}
			<Button variant="secondary" data-comment={i.address} onclick={() => page.open('comment', i.address)} icon={MessageSquare}>Comment</Button>
			{#if i.state !== 'closed'}
				<Button variant="secondary" data-block-issue={i.address} onclick={() => page.open('block', i.address)} icon={Link}>Add dependency</Button>
				<Button variant="secondary" data-add-issue-follower={i.address} onclick={() => page.open('issue-follower', i.address)} icon={GitFork}>Add follower repo</Button>
				<Button variant="secondary" data-close-issue={i.address} onclick={() => page.open('close', i.address)} icon={CircleCheck}>Close issue</Button>
				{#if !i.blocked}<Button variant="secondary" data-pass-issue={i.address} onclick={() => page.open('pass', i.address)} icon={Forward}>Pass to slot</Button>
				<Button variant="primary" data-track-issue={i.address} onclick={() => page.open('track', i.address)} icon={Bot}>Start track</Button>{/if}
			{/if}
		</div>
	</div>
	{#if i.request}<div class="waiting" data-test="request">{i.request.by} asked for it: {i.request.reason}</div>{/if}
	{#if i.state === 'closed'}<Panel title="Closed"><div class="panel-body" data-test="closed">Closed by <SlotLink slot={i.closed_by} />: {i.closing_note}</div></Panel>{/if}
	<div class="grid-2">
		<Panel title="Properties"><PropertyList {rows} /></Panel>
		{#if i.description}<Panel title="Description"><div class="panel-body" data-test="description">{i.description}</div></Panel>{/if}
	</div>
	{#if i.plans.length}
		<Panel title="Plans"><div class="rows" data-test="plans">{#each i.plans as p (p.link)}<div class="row-item"><PlanLine {i} {p} /></div>{/each}</div></Panel>
	{/if}
	{#if i.docs.length}
		<Panel title="Documents" data-test="docs">
			<div class="rows">
				{#each i.docs as d (d.address)}
					{@const plan = i.plans.find((p) => p.link === d.path)}
					<div class="row-item" data-doc-row={d.address}>
						<div class="row-main">
							<div class="row-line">
								<a href={docHash(d.address)} data-doc-link={d.address}>{d.title}</a>
								<span class="mono-sm sub">{d.name}</span>
								{#if plan}<Badge tone="info">Plan</Badge>{/if}
							</div>
							<div class="body-sm sub">by <span class="mono-sm">{d.by}</span>{" "}· version {d.version} · updated {ago(d.updated_at)}</div>
						</div>
					</div>
				{/each}
			</div>
		</Panel>
	{/if}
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
