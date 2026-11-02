<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash, TYPE_BADGE } from '#lib/view.ts';
	import { ArrowDown, ArrowUp, ArrowUpToLine, Bot, Forward, Plus } from 'lucide-svelte';
	import Badge from './Badge.svelte';
	import SlotLink from './SlotLink.svelte';
	import Panel from './Panel.svelte';

	/** Issues by repo, in each repo's order, with tabs for open, closed, and all. */
	type Show = 'open' | 'closed' | 'all';
	const page = usePage();
	let show = $state<Show>('open');
	const all = $derived(page.st!.issues);
	const listed = $derived(all.filter((i) => show === 'all' || i.state === show));
	const repos = $derived([...new Set(listed.map((i) => i.repo))]);
	const tabs: { id: Show; label: string }[] = [
		{ id: 'open', label: 'Open' },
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
		<button class="sd-btn sd-btn-secondary" id="open-issue" onclick={() => page.open('issue', '')}><Plus class="sd-icon" size={16} strokeWidth={2} />Open issue</button>
	</div>
	<div class="sd-tabs" role="tablist" id="issue-filter" aria-label="Which issues">
		{#each tabs as tab (tab.id)}
			<button class="sd-tab" role="tab" aria-selected={show === tab.id} data-show={tab.id} onclick={() => (show = tab.id)}>
				{tab.label}<span class="sd-tab-count">{count(tab.id)}</span>
			</button>
		{/each}
	</div>
	{#each repos as r (r)}
		<Panel title={r} data-repo={r}>
			<div class="rows">
				{#each listed.filter((i) => i.repo === r) as i (i.address)}
					<div class="row-item" data-issue={i.address}>
						<div class="row-main">
							<div class="row-line">
								<a class="mono" href={issueHash(i.address)}>{i.slug}</a>
								<Badge tone={i.state === 'open' ? 'success' : 'neutral'} dot>{i.state === 'open' ? 'Open' : 'Closed'}</Badge>
								<Badge tone={TYPE_BADGE[i.type].tone} test="issue-type">{TYPE_BADGE[i.type].label}</Badge>
								<span>{i.title}</span>
							</div>
							<div class="body-sm sub">
								{#if i.holder}Held by <SlotLink slot={i.holder} />{:else}Not held{/if}{i.request ? ` · ${i.request.by} asked for it` : ''}
							</div>
						</div>
						{#if i.state === 'open'}
							<div class="moves">
								<button class="sd-btn sd-btn-secondary sd-btn-sm" data-pass-issue={i.address} disabled={!!i.holder} title={i.holder ? `Held by ${i.holder}` : 'Pass to slot'}
									onclick={() => page.open('pass', i.address)}><Forward class="sd-icon" size={16} strokeWidth={2} />Pass</button>
								<button class="sd-btn sd-btn-secondary sd-btn-sm" data-track-issue={i.address} disabled={!!i.holder} title={i.holder ? `Held by ${i.holder}` : 'Start track'}
									onclick={() => page.open('track', i.address)}><Bot class="sd-icon" size={16} strokeWidth={2} />Start</button>
							</div>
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
