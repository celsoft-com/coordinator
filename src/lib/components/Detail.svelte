<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { ASK_LABEL, askedPlan, blockerBadge, changeHash, issueHash, slotSecretsHash, LANDING_BADGE, repoHash, repoOf, WORK_PR_BADGE, waiting, when, type SessionView } from '#lib/view.ts';
	import { GitFork, Hand, KeyRound, MessageSquare, MessageSquareReply, Moon, PanelTop, Play, Square, Trash2, TriangleAlert } from '@lucide/svelte';
	import LeashControl from './LeashControl.svelte';
	import LeadControl from './LeadControl.svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Chip from './Chip.svelte';
	import SlotLink from './SlotLink.svelte';
	import { actionsFor, profileHash } from '#lib/schemas/profiles.ts';
	import MessageLine from './MessageLine.svelte';
	import Panel from './Panel.svelte';
	import PropertyList from './PropertyList.svelte';
	import PlanLine from './PlanLine.svelte';

	/** One slot and the agent driving it: what it is, what it is doing, and every Message it sent and got. */
	let { s }: { s: SessionView } = $props();
	const page = usePage();
	const st = $derived(page.st!);
	const thread = $derived(s.slot ? st.messages.filter((m) => m.from === s.slot || m.to === s.slot).reverse() : []);
	const asked = $derived(askedPlan(st.issues, s.ask));
	const held = $derived(st.issues.filter((i) => i.state === 'held' && i.holder === s.slot));
	const finished = $derived(st.issues.filter((i) => i.state === 'closed' && i.closed_by === s.slot));
	/** The actions turned on for its repo that show on the slot view. */
	const slotActions = $derived(s.repo ? actionsFor(st.profiles.profiles, s.repo, 'slot') : []);
	
	const rows = $derived([
		{ key: 'Slot', value: s.slot, mono: true, test: 'slot' },
		{ key: 'Track', value: s.track, mono: true },
		{ key: 'Repo', value: repoOf(s), mono: true, test: 'repo', show: st.repos.some((r) => r.repo === s.repo) ? repoLink : undefined },
		{ key: 'Agent type', value: s.type },
		...(s.profile ? [{ key: 'Profile', show: profileLink, test: 'profile' }] : []),
		{ key: 'Started by', show: startedBy },
		{ key: 'Started', value: when(s.started) },
		...(s.pane ? [{ key: 'Herdr pane', value: s.pane, mono: true }] : []),
		{ key: 'Session ID', value: s.id, mono: true, test: 'uuid' },
		...s.properties.map((p) => ({ key: p.name, value: p.value, test: `property-${p.name}`, href: p.link }))
	]);
</script>

{#snippet profileLink()}<a class="mono" href={profileHash(s.profile!)}>{s.profile}</a>, on top of its Repo's{/snippet}
{#snippet repoLink()}<a href={repoHash(s.repo!)} data-repo-link={s.repo}>{s.repo}</a>{/snippet}
{#snippet startedBy()}{#if s.parent === 'user'}you{:else if s.parent}<SlotLink slot={s.parent} />{:else}not recorded{/if}{/snippet}

<div class="content-stack" data-detail={s.id}>
	<div class="page-head">
		<div class="titles">
			<div class="title-row"><h1 class="title" data-test="track">{s.track}</h1><Chip session={s} />{#if s.slot}<span data-test="stage"><Badge tone="info">{s.stage}</Badge></span>{/if}{#each s.badges as b (b.name)}<span data-slot-badge={b.name} title="Set by {b.by}, {when(b.at)}"><Badge tone={b.tone}>{b.label}</Badge></span>{/each}</div>
			<p class="body-sm sub">Agent · {s.type}</p>
		</div>
		<div class="actions">
			{#if s.slot}
				{#each slotActions as a (a.profile + a.name)}
					<Button variant="secondary" data-action={a.name} title={a.description} onclick={() => page.open('action', `${a.profile}/${a.name}|${s.slot}`)} icon={Play}>{a.label}</Button>
				{/each}
				<Button variant="secondary" data-to={s.slot} onclick={() => page.open('send', s.slot!)} icon={MessageSquare}>Message</Button>
				<Button variant="secondary" data-secrets={s.slot} title="Its worktree's .env.secrets" onclick={() => page.go(slotSecretsHash(s.slot!))} icon={KeyRound}>Secrets</Button>
			{/if}
			{#if !s.ended}
				<Button variant="secondary" data-stop={s.slot} onclick={() => page.act({ type: 'stop', body: { to: s.slot } })} icon={Square}>Stop</Button>
			{/if}
			<Button variant="danger" data-trash={s.id} aria-label="Clean up" title="Clean up" onclick={() => page.open('cleanup', s.id)} icon={Trash2}>Clean up</Button>
		</div>
	</div>

	{#if waiting(s)}
		<div class="waiting" data-test="waiting">
			<TriangleAlert class="sd-icon" size={16} strokeWidth={2} />
			<span>Waiting in its Herdr tab{s.pane ? ` (pane ${s.pane})` : ''}, likely on Claude's folder trust screen. Answer it there.</span>
		</div>
	{/if}

	{#each s.follower_requests as r (r.id)}
		<div class="waiting" data-follower-request={r.id}>
			<GitFork class="sd-icon" size={16} strokeWidth={2} />
			<span><strong>Waiting on you: a follower.</strong> It asks for {r.repo} as its follower{r.existing ? ', taking over the slot or worktree already there' : ''}: {r.task}</span>
			<Button variant="secondary" size="sm" data-decline-follower={r.id} onclick={() => page.act({ type: 'follower_answer', body: { request: r.id, approve: false } })}>Decline</Button>
			<Button variant="primary" size="sm" data-approve-follower={r.id} onclick={() => page.act({ type: 'follower_answer', body: { request: r.id, approve: true } })}>Approve</Button>
		</div>
	{/each}

	{#if s.waits_on.length}
		<div class="waiting" data-test="waits-on-followers">
			<GitFork class="sd-icon" size={16} strokeWidth={2} />
			<span><strong>Landed, waiting on its followers:</strong> {#each s.waits_on as f, i (f)}{i ? ', ' : ''}<SlotLink slot={f} />{/each}. Its issue closes once they land.</span>
		</div>
	{/if}

	{#if s.ask}
		<div class="waiting" data-test="asks">
			<Hand class="sd-icon" size={16} strokeWidth={2} />
			<span><strong>Waiting on you: {ASK_LABEL[s.ask.kind]}.</strong> {s.ask.text}{#if asked}{" "}<a href={asked.plan.link} target="_blank" rel="noopener" data-plan-link>{asked.plan.name}</a>.{/if} {asked ? 'Respond here, or in its session.' : 'Answer it in its session, in its Herdr pane.'}</span>
			{#if asked}<Button variant="primary" size="sm" data-respond={s.id} onclick={() => page.open('respond', s.id)} icon={MessageSquareReply}>Respond</Button>{/if}
			{#if s.pane}<Button variant="secondary" size="sm" data-open-pane={s.id} onclick={() => page.focus(s.id)} icon={PanelTop}>Open its pane</Button>{/if}
		</div>
	{:else if s.quiet}
		<div class="waiting" data-test="quiet">
			<Moon class="sd-icon" size={16} strokeWidth={2} />
			<span><strong>Gone quiet:</strong> at rest since {when(s.idle_since)} with nothing asked. Message it, or open its pane.</span>
		</div>
	{/if}

	<div class="grid-2">
		<div class="content-stack">
			<Panel title="Properties"><PropertyList {rows} /></Panel>
			{#if s.landing}
				<Panel title="Landing" sub={`${s.landing.method === 'pr' ? 'By pull request' : s.landing.method === 'push' ? 'By push to the default branch' : 'No method chosen'} · ${when(s.landing.updated_at)}`} data-test="landing">
					<div class="panel-body landing">
						<div class="row-line"><span data-test="landing-state"><Badge tone={LANDING_BADGE[s.landing.state].tone}>{LANDING_BADGE[s.landing.state].label}</Badge></span><strong>{s.landing.title}</strong></div>
						{#if s.landing.summary}<p class="body-sm" data-test="landing-summary">{s.landing.summary}</p>{/if}
						{#if s.landing.change}<a href={changeHash(s.landing.repo, s.landing.change)} data-test="landing-change">Its summary in {s.landing.repo}'s landings</a>{/if}
						{#if s.landing.link}<a class="mono-sm" href={s.landing.link} target="_blank" rel="noreferrer" data-test="landing-link">{s.landing.link}</a>{/if}
						{#if s.landing.reason}<p class="body-sm reason" data-test="landing-reason">{s.landing.reason}</p>{/if}
						{#if s.landing.during}<p class="body-sm reason" data-test="landing-during">During landing ran {when(s.landing.during.at)}: {s.landing.during.ok ? 'finished' : 'failed'}{s.landing.during.note ? `, ${s.landing.during.note}` : ''}</p>{/if}
						{#if s.landing.commits.length}<ul class="commits mono-sm">{#each s.landing.commits as c (c)}<li>{c}</li>{/each}</ul>{/if}
					</div>
				</Panel>
			{/if}
			{#if s.work_prs?.length}
				<Panel title="Pull requests" sub="Opened with pr as part of the work, never a landing" data-test="work-prs">
					<div class="panel-body landing">
						{#each s.work_prs as w (w.link ?? w.at)}
							<div class="work-pr" data-test="work-pr">
								<div class="row-line"><Badge tone={WORK_PR_BADGE[w.state].tone}>{WORK_PR_BADGE[w.state].label}</Badge><strong>{w.title}</strong></div>
								{#if w.link}<a class="mono-sm" href={w.link} target="_blank" rel="noreferrer">{w.link}</a>{/if}
								<p class="body-sm reason">{w.repo}: {w.head} into {w.base} · {when(w.at)}{w.about ? ` · ${w.about}` : ''}</p>
								{#if w.reason}<p class="body-sm reason">{w.reason}</p>{/if}
							</div>
						{/each}
					</div>
				</Panel>
			{/if}
			{#if s.slot && !s.ended}<Panel title="Leash"><div class="panel-body"><LeashControl {s} /></div></Panel>{/if}
			{#if s.slot}<Panel title="Lead"><div class="panel-body"><LeadControl {s} /></div></Panel>{/if}
		</div>
		<div class="content-stack">
			{#if s.status}
				<Panel title="Description" sub={s.status_at ? `Reported ${when(s.status_at)}` : undefined}>
					<div class="panel-body" data-test="status">{s.status}</div>
				</Panel>
			{/if}
			{#if s.task}
				<Panel title="Task"><div class="panel-body" data-test="task">{s.task}</div></Panel>
			{/if}
			{#if held.length}
				<Panel title="Issues it holds">
					<div class="rows">
						{#each held as i (i.address)}
							<div class="row-item"><div class="row-main"><div class="row-line"><a class="mono" href={issueHash(i.address)}>{i.address}</a><span>{i.title}</span></div>
								{#each i.plans as p (p.link)}<PlanLine {i} {p} />{/each}</div></div>
						{/each}
					</div>
				</Panel>
			{/if}
			{#if finished.length}
				<Panel title="Issues it finished" sub="Closed by this slot on its track, newest first" data-test="finished">
					<div class="rows">
						{#each finished as i (i.address)}
							{@const badge = blockerBadge(i)}
							<div class="row-item" data-finished={i.address}><div class="row-main"><div class="row-line"><a class="mono" href={issueHash(i.address)}>{i.address}</a><span>{i.title}</span><Badge tone={badge.tone}>{badge.label}</Badge></div>
								<div class="body-sm sub">{when(i.state_at)}{i.closing_note ? `: ${i.closing_note}` : ''}</div>
								{#each i.plans as p (p.link)}<PlanLine {i} {p} />{/each}</div></div>
						{/each}
					</div>
				</Panel>
			{/if}
		</div>
	</div>

	{#if s.started_ids.length}
		<Panel title="Agents it started">
			<div class="rows">
				{#each s.started_ids as id (id)}
					{@const child = st.sessions[id]}
					<div class="row-item"><div class="row-line"><SlotLink {id} />{#if child}<Chip session={child} />{/if}</div></div>
				{/each}
			</div>
		</Panel>
	{/if}


	<Panel title="Messages">
		<div id="thread" class="rows">
			{#each thread as m (m.id)}<MessageLine {m} />{:else}<p class="empty">No messages yet.</p>{/each}
		</div>
	</Panel>
</div>
