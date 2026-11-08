<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { EVENTS, variablesOf, PART_KINDS, profileHash, tabOf, type Event, type PartKind } from '#lib/schemas/profiles.ts';
	import { isSelected } from '#lib/service-dark/lib/checklist.js';
	import { Pencil, Trash2 } from '@lucide/svelte';
	import Panel from './Panel.svelte';

	/** One skill group or Event: a group's skills and the Profiles that take from it; an Event's when, its built-in handlers,
	 * its variables, and the Profiles with a handler of it. */
	let { kind, name }: { kind: PartKind; name: string } = $props();
	const page = usePage();
	const v = $derived(page.st!.profiles);
	const group = $derived(kind === 'skill_group' || kind === 'attachment' ? v.skill_groups.find((g) => g.name === name) : undefined);
	const SOURCE_LABELS = { default: 'Skills: shipped', extra: 'Skills: shipped', attached: 'Skills: attached folder', npx: 'Skills: npx skills', plugin: 'Skills: marketplace plugin' } as const;
	const event = $derived(kind === 'event' && name in EVENTS ? { name, description: EVENTS[name as Event].label, ...EVENTS[name as Event] } : undefined);
	const found = $derived(group ?? event);
	const usedBy = $derived(group?.used_by ?? []);
	const inUse = $derived(usedBy.length > 0);
	const skillDesc = (g: string, s: string) => v.skills.find((x) => x.group === g && x.name === s)?.description ?? '';
	/** The Profiles that choose a skill of a group. */
	const choosers = (g: string, s: string) => v.profiles.filter((p) => p.skills[g] && isSelected(p.skills[g], { id: s })).map((p) => p.name);

	async function remove(): Promise<void> {
		const out = await page.act({ type: 'profile_delete', body: { kind: 'attachment', name } });
		if (!out.error) page.go('#skills=' + tabOf(kind));
	}
</script>


<div class="content-stack" data-view="part" data-part="{kind}:{name}">
	<div class="page-head">
		<div class="titles">
			<div class="row-line"><h1 class="title mono">{name}</h1><Badge>{group ? SOURCE_LABELS[group.source] : PART_KINDS[kind === 'attachment' ? 'skill_group' : kind].label}</Badge>{#if group?.missing}<Badge tone="danger">Missing</Badge>{/if}</div>
			<p class="body-sm sub">{found?.description || 'No description.'}</p>
		</div>
		{#if group?.source === 'attached'}
			<div class="actions">
				<Button variant="secondary" id="edit-part" onclick={() => page.open('part-edit', `attachment:${name}`)} icon={Pencil}>Edit</Button>
				<Button variant="secondary" id="delete-part" disabled={inUse}
					title={inUse ? `In use by ${usedBy.join(', ')}; take it out of those first` : 'Detach this folder'}
					onclick={remove} icon={Trash2}>Detach</Button>
			</div>
		{/if}
	</div>

	{#if !found}
		<p class="empty">No {PART_KINDS[kind].label.toLowerCase()} named {name}.</p>
	{:else if group}
		{#if group.folder}
			<Panel title="Folder" sub="Read where it is: a change there reaches agents at their next start." data-test="folder">
				<div class="rows">
					<div class="row-item">
						<div class="row-main">
							<span class="mono">{group.folder}</span>
							{#if group.missing}<div class="body-sm sub">The folder is gone, so its skills are skipped at launch. Edit its path, or detach it.</div>{/if}
						</div>
					</div>
				</div>
			</Panel>
		{/if}
		{#if group.origin}
			<Panel title="Installed from" sub={group.source === 'npx' ? 'Read from npx skills\' lock file, ~/.agents/.skill-lock.json: install, update, or remove it there.' : "Read from Claude's installed plugins: install, update, or remove it with /plugin."} data-test="origin">
				<div class="rows"><div class="row-item"><span class="mono">{group.origin}</span></div></div>
			</Panel>
		{/if}
		<Panel title="Skills" sub="Everything its source has now. A profile takes all of it, which holds as it changes, or some of its skills." data-test="skills">
			<div class="rows">
				{#each group.skills as s (s)}
					<div class="row-item" data-skill={s}>
						<div class="row-main">
							<div class="row-line"><span class="mono">{s}</span></div>
							<div class="body-sm sub clamp">{skillDesc(group.name, s)}</div>
						</div>
						<div class="counts body-sm">{choosers(group.name, s).length ? `Chosen by ${choosers(group.name, s).join(', ')}` : 'Not chosen'}</div>
					</div>
				{:else}<p class="empty">{group.missing ? 'Its folder is gone.' : 'No skills in it.'}</p>{/each}
			</div>
		</Panel>
		<Panel title="Used by" sub="Profiles that take from it." data-test="used-by">
			<div class="rows">
				{#each group.used_by as p (p)}<div class="row-item"><a class="mono" href={profileHash(p)}>{p}</a><span class="body-sm sub">{v.profiles.find((x) => x.name === p)?.skills[group.name] === 'all' ? 'All of it' : 'Some of its skills'}</span></div>{/each}
				{#if !group.used_by.length}<p class="empty">No Profile takes from it yet.</p>{/if}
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
		<Panel title="Profiles" sub="Profiles with an Event Handler of this Event, told after the built-in ones, in each Repo's order." data-test="handled-by">
			<div class="rows">
				{#each v.profiles.flatMap((p) => p.handlers.filter((h) => h.event === name).map((h) => ({ p: p.name, h }))) as a (a.p + a.h.name)}
					<div class="row-item"><div class="row-main"><a class="mono" href={profileHash(a.p)}>{a.p}</a><div class="body-sm sub clamp">{a.h.text}</div></div></div>
				{:else}<p class="empty">No Profile has one.</p>{/each}
			</div>
		</Panel>
	{/if}
</div>
