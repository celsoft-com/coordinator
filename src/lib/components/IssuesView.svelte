<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import Tabs from '#lib/service-dark/components/Tabs.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { ago, groupOf, issueHash, STATE_BADGE, TYPE_BADGE, waitingOn, type IssueState } from '#lib/view.ts';
	import { ArrowDown, ArrowUp, ArrowUpToLine, Bot, Forward, Layers, Sparkles } from '@lucide/svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import { colorStyle } from '#lib/service-dark/lib/colors.js';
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
	/** The latest grouping of any repo, said under the title; each repo's own is on its panel. */
	const groupedAt = $derived(Object.values(page.st!.groupings).map((g) => g.at).sort().at(-1) ?? null);
	let grouping = $state(false);
	let groupNote = $state('');
	/** The group mark's color seed: the group's issues, so every issue in it shares one color and a group keeps it when grouped again. */
	const groupSeed = (repo: string, address: string) => page.st!.groupings[repo]?.groups.find((g) => g.issues.includes(address))?.issues.toSorted().join(' ') ?? null;
	const short = (a: string, repo: string) => (a.split('#')[0] === repo ? a.split('#')[1] : a);

	/** Group every repo's free issues with Sonnet, kept on the bus for Start track to offer. */
	async function group(): Promise<void> {
		grouping = true;
		groupNote = '';
		const out: Record<string, any> = await page.post('issue-groups', {}).catch(() => ({ error: 'the server did not answer' }));
		grouping = false;
		groupNote = out.error || (out.failed?.length ? `Could not group ${out.failed.join(', ')}; their last grouping is kept.` : '');
		await page.poll();
	}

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
			<p class="body-sm sub" data-test="grouped-at">{grouping ? 'Grouping each repo\'s free issues…' : groupedAt ? `Grouped ${ago(groupedAt)}.` : 'Not grouped yet.'}</p>
		</div>
		<Button variant="secondary" id="group-issues" disabled={grouping} title="Find the issues one agent should do together, for Start track to offer"
			onclick={group}><Sparkles class="sd-icon" size={16} strokeWidth={2} />{grouping ? 'Grouping…' : 'Group issues'}</Button>
	</div>
	{#if groupNote}<p class="body-sm sub" data-test="group-note">{groupNote}</p>{/if}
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
								{#if i.state === 'open'}{@const g = groupOf(page.st!.groupings, i)}{@const others = (g?.with ?? []).filter((a) => all.some((x) => x.address === a && x.state === 'open'))}{#if g && others.length}<div class="row-line" data-test="group"><span class="group-mark sd-cat" data-test="group-mark" style={colorStyle({ seed: groupSeed(i.repo, i.address) })}><Layers class="sd-icon" size={16} strokeWidth={2} aria-label="Group" /></span><span>Do with {#each others as a, n (a)}{n ? ', ' : ''}<a class="mono" href={issueHash(a)}>{short(a, i.repo)}</a>{/each}: {g.why}</span></div>{/if}{/if}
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
