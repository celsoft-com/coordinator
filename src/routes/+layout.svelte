<script lang="ts">
	import '#lib/service-dark/tokens.css';
	import '#lib/service-dark/bundle.css';
	import '../app.css';
	import '#lib/icons.ts';

	let { children } = $props();
</script>

{@render children()}
