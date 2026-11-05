<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import Tabs from '#lib/service-dark/components/Tabs.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { hashOf } from '#lib/view.ts';
	import { EVENTS, PART_KINDS, partHash, type EditableKind, type PartKind } from '#lib/schemas/profiles.ts';
	import { Plus } from '@lucide/svelte';
	import Panel from './Panel.svelte';

	/** Everything about the skills agents get: profiles, skill groups, skills, and event handlers, one kind per tab, each row linking to its own page. */
	const page = usePage();
	const v = $derived(page.st!.profiles);
	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };
	const tab = $derived((hashOf(page.hash, 'skills') || 'profile') as PartKind);
	const SUBS: Record<PartKind, string> = {
		profile: 'What a repo picks in its settings: the skill groups, skills, and event handlers its agents get, on top of their Agent Type.',
		skill_group: 'Named sets of skills that profiles include; an Agent Type always loads its own base groups.',
		handler: '',
		event: "The bus's events: the moments in an agent's work it sees, fixed in its code. Under each are its shared handlers, named text the agent is told when the event happens, in every profile that includes one.",
		skill: 'The User Skills the coordinator ships, which skill groups and profiles include: Default Skills, which every agent gets at first, and Extra Skills, used only when chosen. They are read from the coordinator folder, not edited here.'
	};
	const tabs = $derived([
		{ id: 'profile', label: 'Profiles', count: v.profiles.length },
		{ id: 'skill_group', label: 'Skill groups', count: v.skill_groups.length },
		{ id: 'skill', label: 'Skills', count: v.skills.length },
		{ id: 'event', label: 'Events', count: Object.keys(EVENTS).length }
	]);
	const baseOf = (group: string) => Object.entries(v.base).filter(([, gs]) => gs.includes(group)).map(([t]) => `${t} Agent Type`);
	const groupsOf = (skill: string) => v.skill_groups.filter((g) => g.skills.includes(skill)).map((g) => g.name);
	const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
	const usedBy = (u: string[]) => (u.length ? `Used by ${u.join(', ')}` : 'Not used');
</script>

{#snippet add()}
	{#if tab === 'event'}
		<Button variant="secondary" size="sm" id="new-resource" onclick={() => page.open('part', 'handler')}><Plus {...icon} />New event handler</Button>
	{:else if tab !== 'skill'}
		<Button variant="secondary" size="sm" id="new-resource" onclick={() => page.open('part', tab)}><Plus {...icon} />New {PART_KINDS[tab].label.toLowerCase()}</Button>
	{/if}
{/snippet}

<div class="content-stack" data-view="profiles">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Skills</h1>
			<p class="body-sm sub">What agents load and are told in each repo. A repo picks one profile; a profile includes skill groups, single skills, and event handlers, each named and managed here.</p>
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
							<div class="body-sm sub">{n(p.skill_groups.length, 'skill group')}, {n(p.skills.length, 'single skill')}, {n(p.handlers.length, 'event handler')}</div>
						</div>
						<div class="counts body-sm">{usedBy(p.used_by)}</div>
					</a>
				{:else}<p class="empty">No profiles yet. Every agent loads the Default Skills and gets its Agent Type's brief alone.</p>{/each}
			{:else if tab === 'skill_group'}
				{#each v.skill_groups as g (g.name)}
					<a class="row-item row-link" href={partHash('skill_group', g.name)} data-part="skill_group:{g.name}">
						<div class="row-main">
							<div class="row-line"><span class="mono">{g.name}</span><span class="body-sm sub">{n(g.skills.length, 'skill')}</span></div>
							<div class="body-sm sub">{g.description}</div>
						</div>
						<div class="counts body-sm">{usedBy([...baseOf(g.name), ...g.used_by])}</div>
					</a>
				{:else}<p class="empty">No skill groups yet.</p>{/each}
			{:else if tab === 'event'}
				{#each Object.entries(EVENTS) as [event, e] (event)}
					<a class="row-item row-link row-event" href={partHash('event', event)} data-part="event:{event}">
						<div class="row-main">
							<div class="row-line"><span class="mono"><strong>{event}</strong></span><Badge>Built in</Badge></div>
							<div class="body-sm sub">{e.when} {e.how}</div>
						</div>
					</a>
					{#each v.handlers.filter((h) => h.event === event) as h (h.name)}
						<a class="row-item row-link row-nested" href={partHash('handler', h.name)} data-part="handler:{h.name}">
							<div class="row-main">
								<div class="row-line"><span class="mono">{h.name}</span></div>
								<div class="body-sm sub">{h.description}</div>
							</div>
							<div class="counts body-sm">{usedBy(h.used_by)}</div>
						</a>
					{:else}<p class="empty body-sm row-nested">No shared handlers yet.</p>{/each}
				{/each}
			{:else}
				{#each v.skills as s (s.name)}
					<a class="row-item row-link" href={partHash('skill', s.name)} data-skill={s.name}>
						<div class="row-main">
							<div class="row-line"><span class="mono">{s.name}</span>{#each groupsOf(s.name) as g (g)}<Badge>{g}</Badge>{/each}</div>
							<div class="body-sm sub clamp">{s.description}</div>
						</div>
					</a>
				{/each}
			{/if}
		</div>
	</Panel>
</div>
