<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { repoHash } from '#lib/view.ts';
	import { ACTION_VIEWS, EVENTS, everyText, variablesOf, loadedSkills, PART_KINDS, partHash, tabOf, type Event, type PartKind, type Profile, type ProfileHandler, sharedName } from '#lib/schemas/profiles.ts';
	import { ArrowDown, ArrowUp, Layers, Pencil, Play, Plus, Trash2, X } from '@lucide/svelte';
	import Panel from './Panel.svelte';

	/** One profile, skill group, event handler, or skill: what it includes, each linked and removable, and what uses it. */
	let { kind, name }: { kind: PartKind; name: string } = $props();
	const page = usePage();
	const v = $derived(page.st!.profiles);
	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };
	const profile = $derived(kind === 'profile' ? v.profiles.find((p) => p.name === name) : undefined);
	const group = $derived(kind === 'skill_group' ? v.skill_groups.find((g) => g.name === name) : undefined);
	const handler = $derived(kind === 'handler' ? v.handlers.find((i) => i.name === name) : undefined);
	const action = $derived(kind === 'action' ? v.actions.find((a) => a.name === name) : undefined);
	const skill = $derived(kind === 'skill' ? v.skills.find((s) => s.name === name && !s.shadowed_by) : undefined);
	const attachment = $derived(kind === 'attachment' ? v.attachments.find((a) => a.name === name) : undefined);
	const KIND_LABELS = { default: 'Default Skill', extra: 'Extra Skill', attached: 'Attached Skill', available: 'Available Skill' } as const;
	/** Groups and profiles naming any of the attached folder's skills. */
	const attachUsers = $derived(attachment ? [...v.skill_groups.filter((g) => g.skills.some((k) => attachment.skills.includes(k))).map((g) => `the ${g.name} skill group`),
		...v.profiles.filter((p) => p.skills.some((k) => attachment.skills.includes(k))).map((p) => `the ${p.name} profile`)] : []);
	const event = $derived(kind === 'event' && name in EVENTS ? { name, description: EVENTS[name as Event].label, ...EVENTS[name as Event] } : undefined);
	const found = $derived(profile ?? group ?? handler ?? action ?? skill ?? attachment ?? event);
	const base = $derived(kind === 'skill_group' ? Object.entries(v.base).filter(([, gs]) => gs.includes(name)).map(([t]) => t) : []);
	const usedBy = $derived(profile ? [...profile.used_by, ...profile.actions.map((a) => `the ${a} action`)] : attachment ? attachUsers : (group?.used_by ?? handler?.used_by ?? []));
	const inUse = $derived(usedBy.length > 0 || base.length > 0);
	const skillDesc = (s: string) => v.skills.find((x) => x.name === s)?.description ?? 'No longer shipped; skipped at launch.';
	const groupOf = (g: string) => v.skill_groups.find((x) => x.name === g);
	const handlerOf = (i: string) => v.handlers.find((x) => x.name === i);

	async function save(change: Record<string, unknown>): Promise<void> {
		await page.act({ type: 'profile_save', body: { kind, name, change } });
	}
	const without = (xs: string[], x: string) => xs.filter((y) => y !== x);
	/** A Reminder entry's cadence in words: its shared handler's, or its own. */
	const cadenceOf = (event: string, h: ProfileHandler) => {
		const shared = sharedName(h);
		return everyText(event, shared ? handlerOf(shared)?.every : (h as { every?: number }).every);
	};
	/** The event an entry of a profile handles: its shared handler's, or its own. */
	const eventOf = (h: ProfileHandler): Event | undefined => {
		const shared = sharedName(h);
		return shared ? handlerOf(shared)?.event : (h as { event: Event }).event;
	};
	/** The profile's entries for one event, each with its place in the profile's list. */
	const loaded = $derived(profile ? loadedSkills(v.skill_groups, v.base.free ?? [], profile) : []);
	const ofEvent = (p: Profile, e: Event) => p.handlers.map((h, at) => ({ h, at })).filter(({ h }) => eventOf(h) === e);
	/** Move an entry one place among those of its own event. */
	function move(p: Profile, at: number, by: -1 | 1): void {
		const same = ofEvent(p, eventOf(p.handlers[at])!).map((x) => x.at);
		const other = same[same.indexOf(at) + by];
		if (other === undefined) return;
		const order = [...p.handlers];
		[order[at], order[other]] = [order[other], order[at]];
		void save({ handlers: order });
	}

	async function remove(): Promise<void> {
		const out = await page.act({ type: 'profile_delete', body: { kind, name } });
		if (!out.error) page.go('#skills=' + tabOf(kind));
	}
	const pick = (what: string, event = '', index: number | null = null) => page.open('pick', JSON.stringify({ kind, name, what, event, index }));
</script>

{#snippet removeButton(label: string, onclick: () => void)}
	<button type="button" class="sd-iconbtn" aria-label={label} title={label} {onclick}><X {...icon} /></button>
{/snippet}
{#snippet addSkills()}
	<Button variant="secondary" size="sm" data-pick="skill_group" onclick={() => pick('skill_group')} icon={Plus}>Add skill group</Button>
	<Button variant="secondary" size="sm" data-pick="skill" onclick={() => pick('skill')} icon={Plus}>Add skill</Button>
{/snippet}
{#snippet addRepo()}
	<Button variant="secondary" size="sm" data-pick="repo" onclick={() => pick('repo')} icon={Plus}>Turn on for a repo</Button>
{/snippet}
{#snippet addGroupSkill()}
	<Button variant="secondary" size="sm" data-pick="skill" onclick={() => pick('skill')} icon={Plus}>Add skill</Button>
{/snippet}

<div class="content-stack" data-view="part" data-part="{kind}:{name}">
	<div class="page-head">
		<div class="titles">
			<div class="row-line"><h1 class="title mono">{name}</h1><Badge>{skill ? KIND_LABELS[skill.kind] : PART_KINDS[kind].label}</Badge></div>
			<p class="body-sm sub">{found?.description || 'No description.'}</p>
			{#if handler}<p class="body-sm" data-test="handles">Handles <a class="mono" href={partHash('event', handler.event)}>{handler.event}</a>: {EVENTS[handler.event].when} {EVENTS[handler.event].how}{#if everyText(handler.event, handler.every)} <strong data-test="every">{everyText(handler.event, handler.every)}.</strong>{/if}</p>{/if}
		</div>
		{#if kind !== 'skill' && kind !== 'event' && found}
			<div class="actions">
				<Button variant="secondary" id="edit-part" onclick={() => page.open('part-edit', `${kind}:${name}`)} icon={Pencil}>Edit</Button>
				<Button variant="secondary" id="delete-part" disabled={inUse}
					title={inUse ? `In use by ${[...base.map((t) => `the ${t} Agent Type`), ...usedBy].join(', ')}; take it out of those first` : `Delete this ${PART_KINDS[kind].label.toLowerCase()}`}
					onclick={remove} icon={Trash2}>{kind === 'attachment' ? 'Detach' : 'Delete'}</Button>
			</div>
		{/if}
	</div>

	{#if !found}
		<p class="empty">No {PART_KINDS[kind].label.toLowerCase()} named {name}.</p>
	{:else if action}
		<Panel title="Button" sub="What shows, where, and what its agent is told to do when it is pressed." data-test="button">
			<div class="rows">
				<div class="row-item" data-test="button-row">
					<Play {...icon} />
					<div class="row-main">
						<div class="row-line"><strong>{action.label}</strong><Badge>{ACTION_VIEWS[action.view].label}</Badge></div>
						<div class="body-sm sub">{action.task}</div>
					</div>
				</div>
				<div class="row-item">
					<div class="row-main">
						<div class="row-line"><span class="body-sm">Profile</span>{#if action.profile}<a class="mono" href={partHash('profile', action.profile)}>{action.profile}</a>{:else}<span class="body-sm sub">None: the repo's alone</span>{/if}</div>
						<div class="body-sm sub">Its skills and handlers are added on top of the repo's profile, for this agent only.</div>
					</div>
				</div>
			</div>
		</Panel>
		<Panel title="Turned on for" sub="Repos whose {action.view} views show its button." actions={addRepo} data-test="repos">
			<div class="rows">
				{#each action.repos as r (r)}
					<div class="row-item" data-action-repo={r}>
						<div class="row-main"><a class="mono" href={repoHash(r)}>{r}</a></div>
						{@render removeButton(`Turn off for ${r}`, () => save({ repos: without(action.repos, r) }))}
					</div>
				{:else}<p class="empty">No repo yet: its button shows nowhere.</p>{/each}
			</div>
		</Panel>
	{:else if profile}
		<Panel title="Used by" sub="Repos whose agents run with this profile, picked in each repo's settings." data-test="used-by">
			<div class="rows">
				{#each profile.used_by as r (r)}<div class="row-item"><a class="mono" href={repoHash(r)}>{r}</a></div>
				{:else}<p class="empty">No repo picks it yet.</p>{/each}
			</div>
		</Panel>
		<Panel title="Skills" sub="What its agents load on top of their Agent Type's base groups; no other User Skill." actions={addSkills} data-test="skills">
			<div class="rows">
				{#each Object.entries(v.base) as [type, groups] (type)}
					{#each groups as g (g)}
						<div class="row-item" data-base={g}>
							<Layers {...icon} />
							<div class="row-main">
								<div class="row-line"><a class="mono" href={partHash('skill_group', g)}>{g}</a><Badge>From the {type} Agent Type</Badge></div>
								<div class="body-sm sub mono-sm">{groupOf(g)?.skills.join(', ')}</div>
							</div>
						</div>
					{/each}
				{/each}
				{#each profile.skill_groups as g (g)}
					<div class="row-item" data-group={g}>
						<Layers {...icon} />
						<div class="row-main">
							<div class="row-line"><a class="mono" href={partHash('skill_group', g)}>{g}</a><Badge>Skill group</Badge></div>
							<div class="body-sm sub mono-sm">{groupOf(g)?.skills.join(', ')}</div>
						</div>
						{@render removeButton(`Remove ${g}`, () => save({ skill_groups: without(profile.skill_groups, g) }))}
					</div>
				{/each}
				{#each profile.skills as s (s)}
					<div class="row-item" data-skill={s}>
						<div class="row-main">
							<div class="row-line"><a class="mono" href={partHash('skill', s)}>{s}</a><Badge>Skill</Badge></div>
							<div class="body-sm sub clamp">{skillDesc(s)}</div>
						</div>
						{@render removeButton(`Remove ${s}`, () => save({ skills: without(profile.skills, s) }))}
					</div>
				{/each}
				<div class="row-item body-sm sub" data-test="loaded">An agent of the free Agent Type here loads {loaded.length} skills: {loaded.join(', ')}.</div>
			</div>
		</Panel>
		<Panel title="Events" sub="Under each event, the coordinator's built-in handlers come first, then this profile's: shared ones from the Events tab, or ad hoc ones written here for this profile alone, in this order." data-test="handlers">
			<div class="rows">
				{#each Object.entries(EVENTS) as [event, e] (event)}
					{@const list = ofEvent(profile, event as Event)}
					<div class="row-head row-event" data-event={event}>
						<div class="row-main">
							<div class="row-line"><a class="event-name" href={partHash('event', event)}>{e.label}</a><span class="mono body-sm sub">{event}</span></div>
							<div class="body-sm sub">{e.when} {e.how}</div>
						</div>
						<Button variant="quiet" size="sm" data-pick-handler={event} onclick={() => pick('handler', event)} icon={Plus}>Add handler</Button>
					</div>
					{#each v.builtins.filter((b) => b.event === event) as b (b.name)}
						<div class="row-item row-nested" data-builtin={b.name}>
							<div class="row-main">
								<div class="row-line"><span class="mono">{b.name}</span><Badge>Built in</Badge></div>
								<div class="body-sm sub clamp">{b.description}</div>
							</div>
						</div>
					{/each}
					{#each list as { h, at }, n (at)}
						{@const shared = sharedName(h)}
						<div class="row-item row-nested" data-handler={shared ?? `own-${at}`}>
							<div class="row-main">
								<div class="row-line">
									{#if shared}<a class="mono" href={partHash('handler', shared)}>{shared}</a><Badge>Shared</Badge>
									{:else}<span class="body-sm">Written for this profile</span><Badge tone="accent">Ad hoc</Badge>{/if}
									{#if cadenceOf(event, h)}<Badge>{cadenceOf(event, h)}</Badge>{/if}
								</div>
								<div class="body-sm sub clamp">{shared ? handlerOf(shared)?.text : (h as { text: string }).text}</div>
							</div>
							{#if !shared}<button type="button" class="sd-iconbtn" aria-label="Edit this handler" title="Edit" onclick={() => pick('handler', event, at)}><Pencil {...icon} /></button>{/if}
							{#if list.length > 1}
								<button type="button" class="sd-iconbtn" aria-label="Move up" title="Move up" disabled={n === 0} onclick={() => move(profile, at, -1)}><ArrowUp {...icon} /></button>
								<button type="button" class="sd-iconbtn" aria-label="Move down" title="Move down" disabled={n === list.length - 1} onclick={() => move(profile, at, 1)}><ArrowDown {...icon} /></button>
							{/if}
							{@render removeButton('Remove from this profile', () => save({ handlers: profile.handlers.filter((_, k) => k !== at) }))}
						</div>
					{:else}{#if !v.builtins.some((b) => b.event === event)}<p class="empty body-sm row-nested">No handlers yet.</p>{/if}{/each}
				{/each}
			</div>
		</Panel>
	{:else if group}
		<Panel title="Skills" sub="Every agent whose profile includes this group loads these." actions={addGroupSkill} data-test="skills">
			<div class="rows">
				{#each group.skills as s (s)}
					<div class="row-item" data-skill={s}>
						<div class="row-main">
							<a class="mono" href={partHash('skill', s)}>{s}</a>
							<div class="body-sm sub clamp">{skillDesc(s)}</div>
						</div>
						{@render removeButton(`Remove ${s}`, () => save({ skills: without(group.skills, s) }))}
					</div>
				{:else}<p class="empty">No skills yet.</p>{/each}
			</div>
		</Panel>
		<Panel title="Used by" data-test="used-by">
			<div class="rows">
				{#each base as t (t)}<div class="row-item body-sm">Always loaded by the <span class="mono">{t}</span> Agent Type</div>{/each}
				{#each group.used_by as p (p)}<div class="row-item"><a class="mono" href={partHash('profile', p)}>{p}</a></div>{/each}
				{#if !inUse}<p class="empty">No profile includes it yet.</p>{/if}
			</div>
		</Panel>
	{:else if handler}
		<Panel title="What the agent is told" sub={EVENTS[handler.event].how} data-test="text">
			<p class="body prose-pre">{handler.text || 'No text yet.'}</p>
		</Panel>
		<Panel title="Used by" data-test="used-by">
			<div class="rows">
				{#each handler.used_by as p (p)}<div class="row-item"><a class="mono" href={partHash('profile', p)}>{p}</a></div>
				{:else}<p class="empty">No profile includes it yet.</p>{/each}
			</div>
		</Panel>
	{:else if event}
		<Panel title="When it fires" data-test="fires">
			<div class="rows">
				<div class="row-item body-sm"><div class="row-main"><strong>When</strong><span>{event.when}</span></div></div>
				<div class="row-item body-sm"><div class="row-main"><strong>How the agent hears it</strong><span>{event.how}</span></div></div>
				<div class="row-item body-sm"><div class="row-main"><strong>Where the bus fires it</strong><span>{event.source}</span></div></div>
				<div class="row-item body-sm"><div class="row-main"><strong>Its record</strong><span>Each firing is a bus message of type <span class="mono">event</span> to the slot, so its history shows when it fired and which handlers were given.</span></div></div>
			</div>
		</Panel>
		{@const builtins = v.builtins.filter((b) => b.event === name)}
		{#if builtins.length}
			<Panel title="Built-in handlers" sub="The coordinator's own words at this event, given first, before any profile's. They cannot be edited or removed; yours are added after them." data-test="builtins">
				<div class="rows">
					{#each builtins as b (b.name)}
						<div class="row-item" data-builtin={b.name}>
							<div class="row-main">
								<div class="row-line"><span class="mono">{b.name}</span><Badge>Built in</Badge>{#if b.on_slot}<Badge>Agents on a slot</Badge>{/if}</div>
								<div class="body-sm sub">{b.description}</div>
								<p class="body-sm prose-pre">{b.text}</p>
							</div>
						</div>
					{/each}
				</div>
			</Panel>
		{/if}
		<Panel title="Variables" sub="Write any of these as {'{{'}name{'}}'} in a handler's text; each is filled in for the agent it is given to." data-test="variables">
			<div class="rows">
				{#each Object.entries(variablesOf(name as Event)) as [k, d] (k)}
					<div class="row-item body-sm"><div class="row-main"><span class="mono">{'{{'}{k}{'}}'}</span><span class="sub">{d}</span></div></div>
				{/each}
			</div>
		</Panel>
		{@const shared = v.handlers.filter((h) => h.event === name)}
		{#snippet newHandler()}<Button variant="secondary" size="sm" onclick={() => page.open('part', `handler:${name}`)} icon={Plus}>New handler</Button>{/snippet}
		<Panel title="Shared handlers" sub="Named handlers of this event, on the Events tab, included by any profile." actions={newHandler} data-test="shared">
			<div class="rows">
				{#each shared as h (h.name)}
					<a class="row-item row-link" href={partHash('handler', h.name)}>
						<div class="row-main"><div class="row-line"><span class="mono">{h.name}</span>{#if everyText(h.event, h.every)}<Badge>{everyText(h.event, h.every)}</Badge>{/if}</div><div class="body-sm sub">{h.description}</div></div>
						<div class="counts body-sm">{h.used_by.length ? `Used by ${h.used_by.join(', ')}` : 'Not used'}</div>
					</a>
				{:else}<p class="empty">No shared handlers yet.</p>{/each}
			</div>
		</Panel>
		<Panel title="Ad hoc handlers" sub="Written inside one profile for this event; edit them on the profile's page." data-test="adhoc">
			<div class="rows">
				{#each v.profiles.flatMap((p) => p.handlers.filter((h) => !sharedName(h) && (h as { event: string }).event === name).map((h) => ({ p: p.name, text: (h as { text: string }).text }))) as a, n (n)}
					<div class="row-item"><div class="row-main"><a class="mono" href={partHash('profile', a.p)}>{a.p}</a><div class="body-sm sub clamp">{a.text}</div></div></div>
				{:else}<p class="empty">No profile has one.</p>{/each}
			</div>
		</Panel>
	{:else if attachment}
		<Panel title="Folder" sub="Read where it is: a change there reaches agents at their next start." data-test="folder">
			<div class="rows">
				<div class="row-item">
					<div class="row-main">
						<div class="row-line"><span class="mono">{attachment.path}</span>{#if attachment.missing}<Badge tone="danger">Missing</Badge>{/if}</div>
						{#if attachment.missing}<div class="body-sm sub">The folder is gone, so its skills are skipped at launch. Edit its path, or detach it.</div>{/if}
					</div>
				</div>
			</div>
		</Panel>
		<Panel title="Its skills" sub="Each named by its folder's name, like any other skill." data-test="attached-skills">
			<div class="rows">
				{#each v.skills.filter((s) => s.attachment === name) as s (s.folder)}
					<div class="row-item" data-skill={s.name}>
						<div class="row-main">
							<div class="row-line">{#if s.shadowed_by}<span class="mono sub">{s.name}</span><Badge>Not used</Badge>{:else}<a class="mono" href={partHash('skill', s.name)}>{s.name}</a>{/if}</div>
							<div class="body-sm sub clamp">{s.shadowed_by ? `The ${s.shadowed_by} skill of this name is used instead.` : s.description}</div>
						</div>
					</div>
				{:else}<p class="empty">No skill found in it.</p>{/each}
			</div>
		</Panel>
	{:else if skill}
		<Panel title="Folder" data-test="folder">
			<div class="rows">
				<div class="row-item"><div class="row-main"><span class="mono-sm">{skill.folder}</span>{#if skill.attachment}<div class="body-sm sub">Attached with <a class="mono" href={partHash('attachment', skill.attachment)}>{skill.attachment}</a>.</div>{/if}</div></div>
			</div>
		</Panel>
		<Panel title="In skill groups" data-test="groups">
			<div class="rows">
				{#each v.skill_groups.filter((g) => g.skills.includes(name)) as g (g.name)}<div class="row-item"><a class="mono" href={partHash('skill_group', g.name)}>{g.name}</a></div>
				{:else}<p class="empty">In no skill group.</p>{/each}
			</div>
		</Panel>
		<Panel title="In profiles, on its own" data-test="profiles">
			<div class="rows">
				{#each v.profiles.filter((p) => p.skills.includes(name)) as p (p.name)}<div class="row-item"><a class="mono" href={partHash('profile', p.name)}>{p.name}</a></div>
				{:else}<p class="empty">No profile includes it on its own.</p>{/each}
			</div>
		</Panel>
	{/if}
</div>
