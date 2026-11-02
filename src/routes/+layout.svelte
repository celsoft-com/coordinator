<script lang="ts">
	import '#lib/styles/tokens.css';
	import '#lib/styles/bundle.css';
	import '../app.css';

	let { children } = $props();
</script>

{@render children()}
