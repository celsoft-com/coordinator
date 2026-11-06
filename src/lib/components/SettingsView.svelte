<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { SETTINGS, SETTINGS_SCHEMA } from '#lib/schemas/settings.ts';
	import { untrack } from 'svelte';
	import { z } from 'zod';

	/** The server's settings in the kit's Settings, each valid change sent to the bus as the kit waits on it; typing waits a moment first. */
	const page = usePage();

	/** GitHub logins as a list category: each row the login and how its check went; the login dialog adds and edits them. */
	const schema = SETTINGS_SCHEMA.extend({
		github: z
			.array(z.object({ login: z.string().meta({ mono: true }), status: z.string() }))
			.default([])
			.meta({ title: 'GitHub', icon: 'key-round', description: "Each login's SSH key and commit identity, and the orgs that use it. The bus writes them into every repo of those orgs it keeps.", itemName: 'login', itemTitle: 'login', itemSubtitle: 'status' })
	});
	const loginRows = () =>
		(page.st?.logins ?? []).map((l) => ({ login: l.login, status: `${!l.check ? 'Not checked yet' : l.check.ok ? 'Checked' : `Problem: ${l.check.text}`} · ${l.name} <${l.email}> · ${l.orgs.join(', ')}` }));

	function stored(): Record<string, Record<string, unknown>> {
		const values: Record<string, Record<string, unknown>> = {};
		for (const f of page.st?.settings ?? []) {
			const category = SETTINGS[f.name]?.category;
			if (category) (values[category] ??= {})[f.name] = f.value;
		}
		(values as Record<string, unknown>).github = loginRows();
		return values;
	}

	let value = $state(untrack(stored));
	// The logins change on the bus, not here: each poll's list replaces the shown one.
	$effect(() => {
		const rows = loginRows();
		untrack(() => (value = { ...value, github: rows } as typeof value));
	});
	let category = $state<string>();

	/** Save one change; a refusal's sentence shows under the setting, and the kit puts its saved value back. */
	async function changed({ path, value: v }: { path: string; value: unknown }): Promise<string | void> {
		const out = await page.post('settings', { [path.split('.')[1]]: v });
		if (out.error) return out.error;
		await page.poll();
	}
</script>

<div class="content-stack" data-view="settings">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Settings</h1>
			<p class="body-sm sub">The server's settings, saved on the bus. Each change applies at once.</p>
		</div>
	</div>
	<Settings {schema} bind:value bind:category label="Server settings" onchange={changed} onadd={() => page.open('login')} onedit={({ item }) => page.open('login', String(item.login))} />
</div>
