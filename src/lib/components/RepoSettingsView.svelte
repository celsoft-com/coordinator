<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { repoSettingsSchema, shownSettings, storedValue } from '#lib/schemas/repoSettings.ts';
	import { untrack } from 'svelte';

	/** One repo's settings in the kit's Settings, each valid change sent to the bus at once as repo_settings. */
	let { repo }: { repo: string } = $props();
	const page = usePage();

	const stored = () => shownSettings(page.st?.repos.find((r) => r.repo === repo)?.settings ?? {});
	let value = $state(untrack(stored));
	let category = $state<string>();
	const schema = $derived(repoSettingsSchema({ profile: Object.fromEntries((page.st?.profiles.profiles ?? []).map((p) => [p.name, p.name])) }));

	/** Save one change; a refusal's sentence shows under the setting, and the kit puts its saved value back. */
	async function changed({ path, value: v }: { path: string; value: unknown }): Promise<string | void> {
		const out = await page.post('act', { type: 'repo_settings', body: { repo, settings: { [path.split('.')[1]]: storedValue(v) } } });
		if (out.error) return out.error;
		await page.poll();
	}
</script>

<div class="content-stack" data-view="repo-settings" data-repo-settings={repo}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{repo}</h1>
			<p class="body-sm sub">This repo's settings, saved on its record on the bus, each change applying at once; its secrets are on its Secrets view.</p>
		</div>
	</div>
	<Settings {schema} bind:value bind:category label="Repo settings" onchange={changed} />
</div>
