<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import Tabs from '#lib/service-dark/components/Tabs.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash, STATE_BADGE, TYPE_BADGE, waitingOn, type IssueState } from '#lib/view.ts';
	import { ArrowDown, ArrowUp, ArrowUpToLine, Bot, Forward } from '@lucide/svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import SlotLink from './SlotLink.svelte';
	import Panel from './Panel.svelte';

	/** Issues by repo, with tabs for open (in each repo's order), held, closed (newest first), and all. */
	type Show = IssueState | 'all';
	const page = usePage();
	let show = $state<string>('open');
	const all = $derived(page.st!.issues);
	const listed = $derived(all.filter((i) => show === 'all' || i.state === show));
	const repos = $derived([...new Set(listed.map((i) => i.repo))]);
	const tabs: { id: Show; label: string }[] = [
		{ id: 'open', label: 'Open' },
		{ id: 'held', label: 'Held' },
		{ id: 'closed', label: 'Closed' },
		{ id: 'all', label: 'All' }
	];
	const count = (id: Show) => all.filter((i) => id === 'all' || i.state === id).length;
	const moves = [
		{ to: 'top', icon: ArrowUpToLine, label: 'Move to top' },
		{ to: 'up', icon: ArrowUp, label: 'Move up' },
		{ to: 'down', icon: ArrowDown, label: 'Move down' }
	] as const;
</script>

<div class="content-stack" data-view="issues">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Issues</h1>
			<p class="body-sm sub">Work in each repo, in order; the first free open issue is the next one taken.</p>
		</div>
	</div>
	<div id="issue-filter"><Tabs items={tabs.map((t) => ({ ...t, count: count(t.id) }))} bind:value={show} label="Which issues" /></div>
	{#each repos as r (r)}
		<Panel title={r} data-repo={r}>
			<div class="rows">
				{#each listed.filter((i) => i.repo === r) as i (i.address)}
					<div class="row-item" data-issue={i.address}>
						<div class="row-main">
							<div class="row-line">
								<a class="mono" href={issueHash(i.address)}>{i.slug}</a>
								<span data-test="issue-state"><Badge tone={STATE_BADGE[i.state].tone} dot>{STATE_BADGE[i.state].label}</Badge></span>
								<span data-test="issue-type"><Badge tone={TYPE_BADGE[i.type].tone}>{TYPE_BADGE[i.type].label}</Badge></span>
								{#if i.blocked}<span data-test="blocked"><Badge tone="warning">Blocked</Badge></span>{/if}
								<span>{i.title}</span>
							</div>
							<div class="body-sm sub">
								{#if i.holder}Held by <SlotLink slot={i.holder} />{:else}Not held{/if}{i.request ? ` · ${i.request.by} asked for it` : ''}{#if i.blocked}<span data-test="waits-on">{' · waits on '}{#each waitingOn(all, i) as b, n (b)}{n ? ', ' : ''}<a class="mono" href={issueHash(b)}>{b.split('#')[0] === i.repo ? b.split('#')[1] : b}</a>{/each}</span>{/if}
							</div>
						</div>
						{#if i.state === 'open'}
							{#if !i.blocked}<div class="moves">
								<Button variant="secondary" size="sm" data-pass-issue={i.address} title="Pass to slot"
									onclick={() => page.open('pass', i.address)}><Forward class="sd-icon" size={16} strokeWidth={2} />Pass</Button>
								<Button variant="secondary" size="sm" data-track-issue={i.address} title="Start track"
									onclick={() => page.open('track', i.address)}><Bot class="sd-icon" size={16} strokeWidth={2} />Start</Button>
							</div>{/if}
							<div class="moves">
								{#each moves as move (move.to)}
									<button class="sd-iconbtn" data-move={move.to} data-issue-move={i.address} aria-label={move.label} title={move.label}
										onclick={() => page.act({ type: 'issue_move', body: { issue: i.address, to: move.to } })}><move.icon class="sd-icon" size={16} strokeWidth={2} /></button>
								{/each}
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</Panel>
	{:else}
		<p class="empty">No {show === 'all' ? '' : show + ' '}issues.</p>
	{/each}
</div>
