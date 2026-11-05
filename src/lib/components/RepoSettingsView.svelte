<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { REPO_SETTINGS, repoSettingsSchema, shownSettings, storedValue, type RepoSettingField } from '#lib/schemas/repoSettings.ts';
	import { SECRETS_CATEGORY, secretsCategory, type SecretsView } from '#lib/schemas/secrets.ts';
	import { untrack } from 'svelte';

	/** One repo's settings in the kit's Settings, each valid change sent to the bus at once as repo_settings. */
	let { repo }: { repo: string } = $props();
	const page = usePage();

	const NO_SECRETS: SecretsView = { ignored: true, keys: [] };
	const secrets = $derived(page.st?.repos.find((r) => r.repo === repo)?.secrets ?? NO_SECRETS);
	const stored = () => ({ ...shownSettings(page.st?.repos.find((r) => r.repo === repo)?.settings ?? {}), [SECRETS_CATEGORY]: {} });
	let value = $state(untrack(stored));
	let category = $state<string>();
	let note = $state('');
	const schema = $derived(
		repoSettingsSchema({ profile: Object.fromEntries((page.st?.profiles.profiles ?? []).map((p) => [p.name, p.name])) }).extend({ [SECRETS_CATEGORY]: secretsCategory(secrets) })
	);

	/** Values reach the page only on this request, never in the state it polls. */
	async function loadSecrets(): Promise<void> {
		const out: Record<string, any> = await page.post('secrets', { repo }).catch(() => ({ error: 'the server did not answer' }));
		if (out.error) note = out.error;
		else value = { ...value, [SECRETS_CATEGORY]: out.values ?? {} };
	}
	/** Only the Secrets category fetches values, so a visit to Work or Agents never does. */
	$effect(() => void (repo && category === SECRETS_CATEGORY && untrack(loadSecrets)));

	async function saveSecrets({ changes }: { changes: Record<string, unknown> }): Promise<string | void> {
		const out = await page.post('secrets', { repo, changes }).catch(() => ({ error: 'the server did not answer' }));
		if (out.error) return out.error;
		note = `${Object.keys(changes).join(', ')} saved to .env.secrets.`;
		await page.poll();
	}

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
		if (out.error) value = { ...stored(), [SECRETS_CATEGORY]: value[SECRETS_CATEGORY] };
	}
</script>

<div class="content-stack" data-view="repo-settings" data-repo-settings={repo}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{repo}</h1>
			<p class="body-sm sub">This repo's settings, saved on its record on the bus, each change applying at once; its secrets are saved to its .env.secrets with Save.</p>
		</div>
	</div>
	<p id="repo-settings-note" class="form-note" role="status">{note}</p>
	<Settings {schema} bind:value bind:category label="Repo settings" onchange={changed} onsave={saveSecrets} />
</div>
