<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash, STATE_BADGE, TYPE_BADGE, type IssueState } from '#lib/view.ts';
	import { ArrowDown, ArrowUp, ArrowUpToLine, Bot, Forward } from 'lucide-svelte';
	import Badge from './Badge.svelte';
	import SlotLink from './SlotLink.svelte';
	import Panel from './Panel.svelte';

	/** Issues by repo, with tabs for open (in each repo's order), held, closed (newest first), and all. */
	type Show = IssueState | 'all';
	const page = usePage();
	let show = $state<Show>('open');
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
								<Badge tone={STATE_BADGE[i.state].tone} dot test="issue-state">{STATE_BADGE[i.state].label}</Badge>
								<Badge tone={TYPE_BADGE[i.type].tone} test="issue-type">{TYPE_BADGE[i.type].label}</Badge>
								<span>{i.title}</span>
							</div>
							<div class="body-sm sub">
								{#if i.holder}Held by <SlotLink slot={i.holder} />{:else}Not held{/if}{i.request ? ` · ${i.request.by} asked for it` : ''}
							</div>
						</div>
						{#if i.state === 'open'}
							<div class="moves">
								<button class="sd-btn sd-btn-secondary sd-btn-sm" data-pass-issue={i.address} title="Pass to slot"
									onclick={() => page.open('pass', i.address)}><Forward class="sd-icon" size={16} strokeWidth={2} />Pass</button>
								<button class="sd-btn sd-btn-secondary sd-btn-sm" data-track-issue={i.address} title="Start track"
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
