<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import Tabs from '#lib/service-dark/components/Tabs.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { hashOf } from '#lib/view.ts';
	import { ACTION_VIEWS, EVENTS, everyText, PART_KINDS, partHash, type EditableKind, type PartKind } from '#lib/schemas/profiles.ts';
	import { FolderPlus, Plus } from '@lucide/svelte';
	import Panel from './Panel.svelte';

	/** Everything about the skills agents get: profiles, skill groups, skills, and event handlers, one kind per tab, each row linking to its own page. */
	const page = usePage();
	const v = $derived(page.st!.profiles);
	const tab = $derived((hashOf(page.hash, 'skills') || 'profile') as PartKind);
	const SUBS: Record<PartKind, string> = {
		profile: 'What a repo picks in its settings: the skill groups, skills, and event handlers its agents get, on top of their Agent Type.',
		skill_group: 'What profiles include. Each source of skills is a built-in group of everything it has now; make your own to pick some skills from any source. An Agent Type always loads its own base groups.',
		handler: '',
		event: "The bus's events: the moments in an agent's work it sees, fixed in its code. Under each, the coordinator's built-in handlers, which every agent is told first, then your shared handlers, told in every profile that includes one.",
		action: 'Buttons on the repo, slot, or issue view, for the repos each is turned on for. Pressed, one starts an agent told its task, with its profile on top of the repo\'s.',
		skill: 'Every skill, by the group of its source: core, the Default Skills every agent gets; extra, shipped as a bonus; each folder you attach; and available, the ones Claude has in ~/.claude/skills. A skill reaches an agent only through a group its profile includes. Each is used where it is, never edited here.',
		attachment: 'Folders of your own skills, used where they are.'
	};
	const tabs = $derived([
		{ id: 'skill', label: 'Skills', count: v.skills.length },
		{ id: 'skill_group', label: 'Skill groups', count: v.skill_groups.length },
		{ id: 'event', label: 'Events', count: Object.keys(EVENTS).length },
		{ id: 'profile', label: 'Profiles', count: v.profiles.length },
		{ id: 'action', label: 'Actions', count: v.actions.length }
	]);
	const baseOf = (group: string) => Object.entries(v.base).filter(([, gs]) => gs.includes(group)).map(([t]) => `${t} Agent Type`);
	const groupsOf = (skill: string) => v.skill_groups.filter((g) => !g.source && g.skills.includes(skill)).map((g) => g.name);
	const KIND_LABELS = { default: 'Shipped', extra: 'Shipped', attached: 'Attached folder', available: 'From Claude' } as const;
	const builtIn = $derived(v.skill_groups.filter((g) => g.source));
	const own = $derived(v.skill_groups.filter((g) => !g.source));
	const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
	const usedBy = (u: string[]) => (u.length ? `Used by ${u.join(', ')}` : 'Not used');
</script>

{#snippet add()}
	{#if tab === 'event'}
		<Button variant="secondary" size="sm" id="new-resource" onclick={() => page.open('part', 'handler')} icon={Plus}>New event handler</Button>
	{:else if tab === 'skill_group'}
		<Button variant="secondary" size="sm" id="attach-folder" onclick={() => page.open('part', 'attachment')} icon={FolderPlus}>Attach a folder</Button>
		<Button variant="secondary" size="sm" id="new-resource" onclick={() => page.open('part', tab)} icon={Plus}>New skill group</Button>
	{:else if tab !== 'skill'}
		<Button variant="secondary" size="sm" id="new-resource" onclick={() => page.open('part', tab)} icon={Plus}>New {PART_KINDS[tab].label.toLowerCase()}</Button>
	{/if}
{/snippet}

<div class="content-stack" data-view="profiles">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Skills</h1>
			<p class="body-sm sub">What agents load and are told in each repo. A repo picks one profile; a profile includes skill groups and event handlers, each named and managed here.</p>
		</div>
	</div>
	<div id="profiles-tabs"><Tabs items={tabs} value={tab} label="Kind" onchange={(id) => page.go('#skills=' + id)} /></div>
	<Panel title={PART_KINDS[tab].plural} sub={SUBS[tab]} actions={add} data-test="list-{tab}">
		<div class="rows">
			{#if tab === 'profile'}
				{#each v.profiles as p (p.name)}
					<a class="row-item row-link" href={partHash('profile', p.name)} data-part="profile:{p.name}">
						<div class="row-main">
							<div class="row-line"><span class="mono">{p.name}</span></div>
							<div class="body-sm sub">{p.description}</div>
							<div class="body-sm sub">{n(p.skill_groups.length, 'skill group')}, {n(p.handlers.length, 'event handler')}</div>
						</div>
						<div class="counts body-sm">{usedBy(p.used_by)}</div>
					</a>
				{:else}<p class="empty">No profiles yet. Every agent loads the Default Skills and gets its Agent Type's brief alone.</p>{/each}
			{:else if tab === 'action'}
				{#each v.actions as a (a.name)}
					<a class="row-item row-link" href={partHash('action', a.name)} data-part="action:{a.name}">
						<div class="row-main">
							<div class="row-line"><span class="mono">{a.name}</span><Badge>{a.label}</Badge><span class="body-sm sub">{ACTION_VIEWS[a.view].label}</span></div>
							<div class="body-sm sub">{a.description}</div>
						</div>
						<div class="counts body-sm">{a.repos.length ? `On ${a.repos.join(', ')}` : 'On no repo'}</div>
					</a>
				{:else}<p class="empty">No actions yet.</p>{/each}
			{:else if tab === 'skill_group'}
				{#snippet groupRow(g: (typeof v.skill_groups)[number])}
					<a class="row-item row-link" href={partHash('skill_group', g.name)} data-part="skill_group:{g.name}">
						<div class="row-main">
							<div class="row-line"><span class="mono">{g.name}</span>{#if g.source}<Badge tone="info">{KIND_LABELS[g.source]}</Badge>{/if}{#if g.missing}<Badge tone="danger">Missing</Badge>{/if}<span class="body-sm sub">{n(g.skills.length, 'skill')}</span></div>
							<div class="body-sm sub">{g.description}</div>
							{#if g.folder}<div class="body-sm sub mono-sm">{g.folder}</div>{/if}
						</div>
						<div class="counts body-sm">{usedBy([...baseOf(g.name), ...g.used_by])}</div>
					</a>
				{/snippet}
				<div class="row-head" data-test="built-in-groups"><div class="row-main"><div class="row-line"><strong>Built in</strong></div><div class="body-sm sub">One per source of skills, holding everything it has now; never edited here.</div></div></div>
				{#each builtIn as g (g.name)}{@render groupRow(g)}{/each}
				<div class="row-head" data-test="own-groups"><div class="row-main"><div class="row-line"><strong>Yours</strong></div><div class="body-sm sub">Sets of skills you pick from any source.</div></div></div>
				{#each own as g (g.name)}{@render groupRow(g)}{:else}<p class="empty row-nested">None yet.</p>{/each}
			{:else if tab === 'event'}
				{#each Object.entries(EVENTS) as [event, e] (event)}
					<div class="row-head row-event" data-part="event:{event}">
						<div class="row-main">
							<div class="row-line"><a class="event-name" href={partHash('event', event)}>{e.label}</a><span class="mono body-sm sub">{event}</span></div>
							<div class="body-sm sub">{e.when} {e.how}</div>
						</div>
						<Button variant="quiet" size="sm" data-new-handler={event} onclick={() => page.open('part', `handler:${event}`)} icon={Plus}>Add handler</Button>
					</div>
					{#each v.builtins.filter((b) => b.event === event) as b (b.name)}
						<a class="row-item row-link row-nested" href={partHash('event', event)} data-builtin={b.name}>
							<div class="row-main">
								<div class="row-line"><span class="mono">{b.name}</span><Badge>Built in</Badge></div>
								<div class="body-sm sub">{b.description}</div>
							</div>
							<div class="counts body-sm">Every agent{b.on_slot ? ' on a slot' : ''}</div>
						</a>
					{/each}
					{#each v.handlers.filter((h) => h.event === event) as h (h.name)}
						<a class="row-item row-link row-nested" href={partHash('handler', h.name)} data-part="handler:{h.name}">
							<div class="row-main">
								<div class="row-line"><span class="mono">{h.name}</span>{#if everyText(h.event, h.every)}<Badge>{everyText(h.event, h.every)}</Badge>{/if}</div>
								<div class="body-sm sub">{h.description}</div>
							</div>
							<div class="counts body-sm">{usedBy(h.used_by)}</div>
						</a>
					{:else}{#if !v.builtins.some((b) => b.event === event)}<p class="empty body-sm row-nested">No handlers yet.</p>{/if}{/each}
				{/each}
			{:else}
				{#each v.skills as s (s.folder)}
					{#if s.shadowed_by}
						<div class="row-item" data-skill={s.name} data-shadowed="true">
							<div class="row-main">
								<div class="row-line"><span class="mono sub">{s.name}</span><Badge>{s.group}</Badge></div>
								<div class="body-sm sub">Not used: a skill of this name from an earlier source is. <span class="mono-sm">{s.folder}</span></div>
							</div>
						</div>
					{:else}
						<a class="row-item row-link" href={partHash('skill', s.name)} data-skill={s.name}>
							<div class="row-main">
								<div class="row-line"><span class="mono">{s.name}</span><Badge tone="info">{s.group}</Badge>{#each groupsOf(s.name) as g (g)}<Badge>{g}</Badge>{/each}</div>
								<div class="body-sm sub clamp">{s.description}</div>
							</div>
						</a>
					{/if}
				{/each}
			{/if}
		</div>
	</Panel>
</div>
