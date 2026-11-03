<script lang="ts">
	import '#lib/service-dark/tokens.css';
	import '#lib/service-dark/bundle.css';
	import '../app.css';

	let { children } = $props();
</script>

{@render children()}
