import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			// The page is served by the coordinator's own Node entry, so the build's handler is all it uses.
			adapter: adapter({ precompress: false })
		})
	],
	// Python's virtualenv and the bus state never change the page, so Vite does not watch them.
	server: { watch: { ignored: ['**/.venv/**', '**/tmp/**', '**/tests/**', '**/harness/**', '**/.coord/**'] } },
	// Icons ship as Svelte sources, so the page's server code compiles them in rather than loading them at run time.
	ssr: { noExternal: ['@lucide/svelte'] },
	// Source maps name every package compiled into the page, for the package's third-party notices; they never ship.
	build: { sourcemap: true }
});
