<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { REPO_SETTINGS, repoSettingsSchema, shownSettings, storedValue, type RepoSettingField } from '#lib/schemas/repoSettings.ts';
	import { untrack } from 'svelte';

	/** One repo's settings in the kit's Settings, each valid change sent to the bus at once as repo_settings. */
	let { repo }: { repo: string } = $props();
	const page = usePage();

	const stored = () => shownSettings(page.st?.repos.find((r) => r.repo === repo)?.settings ?? {});
	let value = $state(untrack(stored));
	let category = $state<string>();
	let note = $state('');
	const schema = $derived(repoSettingsSchema({ profile: Object.fromEntries((page.st?.profiles.profiles ?? []).map((p) => [p.name, p.name])) }));

	/** A typed setting (one without choices) is saved once typing pauses, not on every key. */
	const TYPING_MS = 700;
	const typing = new Map<string, ReturnType<typeof setTimeout>>();

	function changed({ path, value: v }: { path: string; value: unknown }): void {
		const name = path.split('.')[1];
		clearTimeout(typing.get(path));
		if ((REPO_SETTINGS as Record<string, RepoSettingField>)[name]?.options) void save(name, v);
		else typing.set(path, setTimeout(() => void save(name, v), TYPING_MS));
	}

	async function save(name: string, v: unknown): Promise<void> {
		const out = await page.post('act', { type: 'repo_settings', body: { repo, settings: { [name]: storedValue(v) } } });
		note = out.error ?? '';
		await page.poll();
		if (out.error) value = stored();
	}
</script>

<div class="content-stack" data-view="repo-settings" data-repo-settings={repo}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{repo}</h1>
			<p class="body-sm sub">This repo's settings, saved on its record on the bus, each change applying at once; its secrets are on its Secrets view.</p>
		</div>
	</div>
	<p id="repo-settings-note" class="form-note" role="status">{note}</p>
	<Settings {schema} bind:value bind:category label="Repo settings" onchange={changed} />
</div>
