import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** The real page built on its own: `#lib` as the app resolves it, and a mockup's state and answers from the files it names. */
export function mockupConfig(state: string, answers: string, outDir: string) {
	return defineConfig({
		configFile: false,
		root: here('.'),
		logLevel: 'warn',
		plugins: [svelte()],
		resolve: {
			alias: [
				{ find: /^#lib\/(.*)$/, replacement: here('../src/lib/') + '$1' },
				{ find: 'mock:state', replacement: state },
				{ find: 'mock:answers', replacement: answers }
			]
		},
		build: { outDir, emptyOutDir: true, assetsInlineLimit: Number.MAX_SAFE_INTEGER, cssCodeSplit: false, modulePreload: false, rolldownOptions: { output: { codeSplitting: false } } }
	});
}
