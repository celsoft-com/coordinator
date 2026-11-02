<script lang="ts">
	import type { Resources } from '#lib/view.ts';

	let { r }: { r: Resources } = $props();
	const gb = (n: number) => `${n.toFixed(1)} GB`;
	// Each bar fills to how much of the resource is used. Only memory has a state of its own, macOS's pressure level, and
	// its word is in the row.
	const rows = $derived([
		{ name: 'Memory', value: `${gb(r.memory.available)} free · ${r.memory.pressure}`, used: 1 - r.memory.available / r.memory.total, warn: r.memory.pressure !== 'normal' },
		{ name: 'Swap', value: `${gb(r.swap)} in use`, used: r.swap / r.memory.total, warn: false },
		{ name: 'Disk', value: `${gb(r.disk.free)} free`, used: 1 - r.disk.free / r.disk.total, warn: false },
		{ name: 'Load', value: `${r.load.now.toFixed(1)} on ${r.load.cores} cores`, used: r.load.now / r.load.cores, warn: false }
	]);
	const percent = (used: number) => Math.round(Math.min(1, Math.max(0, used)) * 100);
</script>

<section class="resources" aria-label="System resources" data-test="resources">
	<div class="sd-side-label">Resources</div>
	{#each rows as row (row.name)}
		<div class="resource" data-resource={row.name.toLowerCase()}>
			<div class="resource-row body-sm"><span>{row.name}</span><span class="resource-value">{row.value}</span></div>
			<div class="resource-bar" role="meter" aria-label="{row.name}: {row.value}" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(row.used)}>
				<i class:warn={row.warn} style:width="{percent(row.used)}%"></i>
			</div>
		</div>
	{/each}
</section>
